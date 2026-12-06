/**
 * Подключение устройства: разбор ссылки, выбор мастер-ключа и его проверка.
 * Вынесено из ui.ts, чтобы логику можно было проверять без Obsidian.
 */
import type { Api } from "./api";
import { decryptManifest, fromB64Url, manifestKey, randomBytes } from "./crypto";
import { t } from "./i18n";
import type { PublicVault } from "./types";

export interface PairLink {
  serverUrl: string;
  vaultId: string;
  invite: string;
  /** Мастер-ключ хранилища из фрагмента ссылки; на сервер не отправляется. */
  key?: Uint8Array;
}

/** Разбирает ссылку вида https://host/pair?v=…&t=…#k=… */
export function parsePairLink(raw: string): PairLink {
  const value = raw.trim();
  if (!value) throw new Error(t("pair.errEmptyLink"));
  const withScheme = value.includes("://") ? value : "https://" + value;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(t("pair.errBadLink"));
  }
  const vaultId = url.searchParams.get("v");
  const invite = url.searchParams.get("t");
  if (!vaultId || !invite) {
    throw new Error(t("pair.errNoParams"));
  }

  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const rawKey = hash.get("k");
  let key: Uint8Array | undefined;
  if (rawKey) {
    try {
      key = fromB64Url(rawKey);
    } catch {
      throw new Error(t("pair.errBadKey"));
    }
    if (key.length !== 32) throw new Error(t("pair.errBadKey"));
  }

  return { serverUrl: url.origin, vaultId, invite, key };
}

/**
 * Ключ для подключения: из фрагмента ссылки или новый — но только у совсем
 * пустого хранилища. Если ключ уже где-то есть, второй ключ сделает старые
 * данные нечитаемыми, поэтому такую ссылку отклоняем.
 */
export function chooseMasterKey(
  link: PairLink,
  info: PublicVault,
): { key: Uint8Array; created: boolean } {
  if (link.key) return { key: link.key, created: false };
  // Старые серверы не знают requires_key: остаётся прежний признак has_key.
  if (info.requires_key ?? info.has_key) {
    throw new Error(t("pair.errLinkWithoutKey"));
  }
  return { key: randomBytes(32), created: true };
}

/**
 * Проверяет, что ключ расшифровывает голову хранилища. Иначе первая же
 * синхронизация упадёт невнятным «invalid tag».
 */
export async function verifyMasterKey(
  api: Api,
  vaultId: string,
  master: Uint8Array,
): Promise<void> {
  const head = await api.head(vaultId, "", 0);
  if (!head.commit || !head.manifest) return;
  const encrypted = await api.getBlob(vaultId, head.manifest);
  try {
    decryptManifest(manifestKey(master), vaultId, encrypted);
  } catch {
    throw new Error(t("pair.errKeyMismatch"));
  }
}
