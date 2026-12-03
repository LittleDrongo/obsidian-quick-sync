/**
 * Разовое подключение рабочего vault к серверу Quick Sync.
 *
 * Два режима:
 *  1. Всё с нуля: создаёт администратора, хранилище и приглашение (QS_INVITE не задан).
 *  2. К готовому хранилищу: QS_VAULT_ID + QS_INVITE — сразу спаривание.
 *
 * Запуск: node scripts/pair-vault.cjs <путь к data.json>
 */
import { writeFileSync } from "node:fs";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import {
  defaultKdf,
  deriveKek,
  normalizeMnemonic,
  randomBytes,
  toB64,
  wrapMaster,
} from "../src/crypto";

const BASE = process.env.QS_URL ?? "";
const ADMIN_LOGIN = process.env.QS_LOGIN ?? "admin";
const VAULT_NAME = process.env.QS_VAULT ?? "Notes";
const DEVICE_NAME = process.env.QS_DEVICE ?? "Desktop";
const GIVEN_VAULT = process.env.QS_VAULT_ID ?? "";
const GIVEN_INVITE = process.env.QS_INVITE ?? "";

if (!BASE) {
  throw new Error("QS_URL не задан: укажите адрес сервера, например QS_URL=https://sync.example.com");
}

let cookie = "";

async function http(
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const headers = new Headers(init.headers ?? {});
  if (cookie) headers.set("Cookie", cookie);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  const response = await fetch(BASE + path, { ...init, body, headers });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  const text = await response.text();
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed };
}

function words(count: number): string[] {
  const bytes = randomBytes(count * 2);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(wordlist[((bytes[i * 2] << 8) | bytes[i * 2 + 1]) % wordlist.length]);
  }
  return out;
}

async function main(): Promise<void> {
  const dataPath = process.argv[2];
  if (!dataPath) throw new Error("укажите путь к data.json");

  let vaultId = GIVEN_VAULT;
  let token = GIVEN_INVITE;
  let adminPassword: string | null = null;

  if (!vaultId || !token) {
    adminPassword = words(3).join("-") + "-" + (randomBytes(2)[0] * 257 + randomBytes(1)[0]);

    const setup = await http("/setup", {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login: ADMIN_LOGIN, password: adminPassword }).toString(),
    });
    if (setup.status !== 200 && setup.status !== 303) {
      throw new Error(`/setup: ${setup.status} — администратор уже существует`);
    }

    const vault = await http("/api/v1/vaults", { method: "POST", json: { name: VAULT_NAME } });
    if (vault.status !== 201) throw new Error(`vault: ${vault.status}`);
    vaultId = vault.body.vault.id;

    const invite = await http(`/api/v1/vaults/${vaultId}/invites`, { method: "POST" });
    if (invite.status !== 201) throw new Error(`invite: ${invite.status}`);
    token = invite.body.token;
  }

  const vaultPassword = words(5).join(" ");
  const kdf = defaultKdf();
  const kek = await deriveKek(vaultPassword, kdf);
  const master = randomBytes(32);
  const envelope = wrapMaster(master, kek);

  const recovery = generateMnemonic(wordlist, 256);
  const recoveryKdf = defaultKdf();
  const recoveryKek = await deriveKek(normalizeMnemonic(recovery), recoveryKdf);
  const recoveryEnvelope = wrapMaster(master, recoveryKek, true);

  const pair = await http("/api/v1/pair", {
    method: "POST",
    json: {
      invite: token,
      device_name: DEVICE_NAME,
      kdf: JSON.stringify(kdf),
      key_envelope: JSON.stringify(envelope),
      recovery_envelope: JSON.stringify({ ...recoveryEnvelope, kdf: recoveryKdf }),
    },
  });
  if (pair.status !== 201) throw new Error(`pair: ${pair.status} ${JSON.stringify(pair.body)}`);

  const settings = {
    serverUrl: BASE,
    vaultId,
    deviceId: pair.body.device_id,
    deviceToken: pair.body.device_token,
    deviceName: DEVICE_NAME,
    masterKey: toB64(master),
    baseCommit: "",
    baseManifest: null,
    cache: {},
    syncOnStart: true,
    autoPoll: true,
    excludes: "",
    lastSync: 0,
    lastError: "",
  };
  writeFileSync(dataPath, JSON.stringify(settings, null, 2), { mode: 0o600 });

  const report: Record<string, unknown> = {
    vault_id: vaultId,
    vault_name: pair.body.vault_name,
    device_id: pair.body.device_id,
    vault_password: vaultPassword,
    recovery_phrase: recovery,
  };
  if (adminPassword) {
    report.admin_login = ADMIN_LOGIN;
    report.admin_password = adminPassword;
  }
  console.log(JSON.stringify(report, null, 2));
}

await main();
