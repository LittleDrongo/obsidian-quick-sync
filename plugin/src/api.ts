/** HTTP-клиент к серверу Quick Sync. */
import { requestUrl, type RequestUrlResponse } from "obsidian";
import { t } from "./i18n";
import type { CommitDTO, HeadResponse, PairResponse, PublicVault } from "./types";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class HeadConflictError extends ApiError {
  constructor(
    public readonly head: string,
    public readonly manifest: string,
    public readonly parents: string[],
    body?: unknown,
  ) {
    super(409, t("api.headConflict"), body);
    this.name = "HeadConflictError";
  }
}

interface CallOptions {
  method?: string;
  json?: unknown;
  body?: ArrayBuffer;
  contentType?: string;
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(data.length);
  copy.set(data);
  return copy.buffer;
}

function errorMessage(body: unknown, status: number): string {
  if (body && typeof body === "object" && "error" in body) {
    const text = (body as { error?: unknown }).error;
    if (typeof text === "string" && text) return text;
  }
  return `сервер ответил ${status}`;
}

export class Api {
  private readonly base: string;

  constructor(serverUrl: string, private readonly token = "") {
    this.base = serverUrl.replace(/\/+$/, "");
  }

  private async call(path: string, opts: CallOptions = {}): Promise<RequestUrlResponse> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;

    let body: string | ArrayBuffer | undefined;
    if (opts.json !== undefined) {
      body = JSON.stringify(opts.json);
      headers["Content-Type"] = "application/json";
    } else if (opts.body) {
      body = opts.body;
      headers["Content-Type"] = opts.contentType ?? "application/octet-stream";
    }

    const response = await requestUrl({
      url: this.base + path,
      method: opts.method ?? "GET",
      headers,
      body,
      throw: false,
    });

    if (response.status >= 400) {
      let parsed: unknown;
      try {
        parsed = response.json;
      } catch {
        parsed = undefined;
      }
      if (response.status === 409 && parsed && typeof parsed === "object" && "head" in parsed) {
        const conflict = parsed as { head?: string; manifest?: string; parents?: string[] };
        throw new HeadConflictError(
          conflict.head ?? "",
          conflict.manifest ?? "",
          conflict.parents ?? [],
          parsed,
        );
      }
      throw new ApiError(response.status, errorMessage(parsed, response.status), parsed);
    }
    return response;
  }

  /** Голова хранилища. wait > 0 — long-poll до изменения. */
  async head(vaultId: string, since: string, wait = 0): Promise<HeadResponse> {
    const query = new URLSearchParams();
    if (wait > 0) query.set("wait", String(wait));
    if (since) query.set("since", since);
    const suffix = query.toString() ? `?${query.toString()}` : "";
    const response = await this.call(`/api/v1/vaults/${vaultId}/head${suffix}`);
    return response.json as HeadResponse;
  }

  /** Коммит по идентификатору. */
  async commit(vaultId: string, commitId: string): Promise<CommitDTO> {
    const response = await this.call(`/api/v1/vaults/${vaultId}/commits/${commitId}`);
    return (response.json as { commit: CommitDTO }).commit;
  }

  /** Журнал хранилища. */
  async journal(vaultId: string, limit = 50): Promise<CommitDTO[]> {
    const response = await this.call(`/api/v1/vaults/${vaultId}/journal?limit=${limit}`);
    return (response.json as { commits: CommitDTO[] }).commits ?? [];
  }

  /** Каких блобов не хватает на сервере. */
  async missing(vaultId: string, hashes: string[]): Promise<string[]> {
    const response = await this.call(`/api/v1/vaults/${vaultId}/have`, {
      method: "POST",
      json: { hashes },
    });
    return (response.json as { missing: string[] }).missing ?? [];
  }

  /** Скачать шифртекст. */
  async getBlob(vaultId: string, hash: string): Promise<Uint8Array> {
    const response = await this.call(`/api/v1/vaults/${vaultId}/blobs/${hash}`);
    return new Uint8Array(response.arrayBuffer);
  }

  /** Загрузить шифртекст. */
  async putBlob(vaultId: string, hash: string, data: Uint8Array): Promise<void> {
    await this.call(`/api/v1/vaults/${vaultId}/blobs/${hash}`, {
      method: "PUT",
      body: toArrayBuffer(data),
    });
  }

  /** Создать коммит. При расхождении головы бросает HeadConflictError. */
  async createCommit(
    vaultId: string,
    payload: {
      id: string;
      parents: string[];
      manifest: string;
      stats: Record<string, number>;
      bytes_added: number;
    },
  ): Promise<CommitDTO> {
    const response = await this.call(`/api/v1/vaults/${vaultId}/commits`, {
      method: "POST",
      json: payload,
    });
    return (response.json as { commit: CommitDTO }).commit;
  }

  /** Расход хранилища и общий расход владельца. */
  async usage(vaultId: string): Promise<{
    used_bytes: number;
    owner_used_bytes: number;
    quota_bytes: number;
  }> {
    const response = await this.call(`/api/v1/vaults/${vaultId}/usage`);
    return response.json as { used_bytes: number; owner_used_bytes: number; quota_bytes: number };
  }

  /** Приглашение для нового устройства (доступно и по токену устройства). */
  async createInvite(vaultId: string): Promise<{ token: string; url: string; expires_at: string }> {
    const response = await this.call(`/api/v1/vaults/${vaultId}/invites`, { method: "POST" });
    return response.json as { token: string; url: string; expires_at: string };
  }

  /** Отозвать собственное устройство: нужно, если подключение не прошло проверку. */
  async revokeSelf(vaultId: string): Promise<void> {
    await this.call(`/api/v1/vaults/${vaultId}/devices/self`, { method: "DELETE" });
  }

  /** Публичные данные хранилища по приглашению. */
  async publicVault(vaultId: string, invite: string): Promise<PublicVault> {
    const response = await this.call(
      `/api/v1/public/vaults/${vaultId}?t=${encodeURIComponent(invite)}`,
    );
    return response.json as PublicVault;
  }

  /** Конверт ключа по приглашению. null — хранилище ещё без ключа. */
  async publicKey(
    vaultId: string,
    invite: string,
  ): Promise<{ kdf: string; key_envelope: string } | null> {
    try {
      const response = await this.call(
        `/api/v1/public/vaults/${vaultId}/key?t=${encodeURIComponent(invite)}`,
      );
      return response.json as { kdf: string; key_envelope: string };
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }

  /** Спаривание: обмен приглашения на токен устройства. */
  async pair(payload: {
    invite: string;
    device_name: string;
    kdf?: string;
    key_envelope?: string;
    recovery_envelope?: string;
  }): Promise<PairResponse> {
    const response = await this.call("/api/v1/pair", { method: "POST", json: payload });
    return response.json as PairResponse;
  }
}
