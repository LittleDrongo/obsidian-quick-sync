/**
 * Крипто плагина: Argon2id → KEK → конверт мастер-ключа → подключи.
 * Сервер не видит ни пароль, ни ключи.
 */
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hmac } from "@noble/hashes/hmac.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { argon2id } from "hash-wasm";
import type { Envelope, KdfParams } from "./types";

const AAD_ENVELOPE = "qs-envelope-v1";
const AAD_RECOVERY = "qs-recovery-v1";
const AAD_MANIFEST = "qs-manifest-v1";
const AAD_BLOB = "qs-blob-v1";
const LABEL_BLOB = "qs-blob-key-v1";
const LABEL_MANIFEST = "qs-manifest-key-v1";

/** Параметры KDF по умолчанию: 64 МиБ, 3 итерации, 1 поток. */
export function defaultKdf(): KdfParams {
  return { alg: "argon2id", salt: toB64(randomBytes(16)), m: 65536, t: 3, p: 1, v: 1 };
}

/** Случайные байты. */
export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

/** Uint8Array → base64. */
export function toB64(data: Uint8Array): string {
  let s = "";
  for (const b of data) s += String.fromCharCode(b);
  return btoa(s);
}

/** base64 → Uint8Array. */
export function fromB64(value: string): Uint8Array {
  const bin = atob(value);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Uint8Array → base64url без паддинга (для фрагмента ссылки). */
export function toB64Url(data: Uint8Array): string {
  return toB64(data).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** base64url → Uint8Array. */
export function fromB64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return fromB64(padded);
}

/** SHA-256 в hex. */
export function sha256Hex(data: Uint8Array): string {
  return bytesToHex(sha256(data));
}

/** Разбор параметров KDF, пришедших с сервера. */
export function parseKdf(raw: string): KdfParams {
  const parsed = JSON.parse(raw) as Partial<KdfParams>;
  if (!parsed || parsed.alg !== "argon2id" || !parsed.salt) {
    throw new Error("unknown KDF parameters from server");
  }
  return {
    alg: "argon2id",
    salt: parsed.salt,
    m: parsed.m ?? 65536,
    t: parsed.t ?? 3,
    p: parsed.p ?? 1,
    v: 1,
  };
}

/** Ключ шифрования ключа из пароля. */
export async function deriveKek(password: string, kdf: KdfParams): Promise<Uint8Array> {
  if (!password) throw new Error("empty password");
  const derived = await argon2id({
    password: utf8ToBytes(password.normalize("NFKC")),
    salt: fromB64(kdf.salt),
    parallelism: kdf.p,
    iterations: kdf.t,
    memorySize: kdf.m,
    hashLength: 32,
    outputType: "binary",
  });
  return derived;
}

/** Заворачивает мастер-ключ паролем. */
export function wrapMaster(master: Uint8Array, kek: Uint8Array, recovery = false): Envelope {
  const nonce = randomBytes(24);
  const aad = utf8ToBytes(recovery ? AAD_RECOVERY : AAD_ENVELOPE);
  const ct = xchacha20poly1305(kek, nonce, aad).encrypt(master);
  return { v: 1, nonce: toB64(nonce), ct: toB64(ct) };
}

/** Разворачивает мастер-ключ. Неверный пароль — исключение (не прошёл тег). */
export function unwrapMaster(envelope: Envelope, kek: Uint8Array, recovery = false): Uint8Array {
  const nonce = fromB64(envelope.nonce);
  const aad = utf8ToBytes(recovery ? AAD_RECOVERY : AAD_ENVELOPE);
  return xchacha20poly1305(kek, nonce, aad).decrypt(fromB64(envelope.ct));
}

/** Подключ из мастер-ключа через HKDF. */
export function deriveSubkey(master: Uint8Array, label: string): Uint8Array {
  return hkdf(sha256, master, new Uint8Array(0), utf8ToBytes(label), 32);
}

/** Ключ блобов. */
export function blobKey(master: Uint8Array): Uint8Array {
  return deriveSubkey(master, LABEL_BLOB);
}

/** Ключ манифеста. */
export function manifestKey(master: Uint8Array): Uint8Array {
  return deriveSubkey(master, LABEL_MANIFEST);
}

/**
 * Шифрует файл. Nonce детерминированный (HMAC от хэша открытого текста),
 * поэтому одинаковое содержимое даёт одинаковый шифртекст и дедуплицируется
 * на сервере. Повтор nonce возможен только при совпадении содержимого.
 */
export function encryptBlob(
  key: Uint8Array,
  vaultId: string,
  plainHash: string,
  data: Uint8Array,
): { hash: string; bytes: Uint8Array } {
  const nonce = hmac(sha256, key, utf8ToBytes("nonce:" + plainHash)).slice(0, 24);
  const aad = utf8ToBytes(`${AAD_BLOB}:${vaultId}:${plainHash}`);
  const ct = xchacha20poly1305(key, nonce, aad).encrypt(data);
  return { hash: sha256Hex(ct), bytes: ct };
}

/** Расшифровывает файл, проверяя привязку к хранилищу и хэшу. */
export function decryptBlob(
  key: Uint8Array,
  vaultId: string,
  plainHash: string,
  data: Uint8Array,
): Uint8Array {
  const nonce = hmac(sha256, key, utf8ToBytes("nonce:" + plainHash)).slice(0, 24);
  const aad = utf8ToBytes(`${AAD_BLOB}:${vaultId}:${plainHash}`);
  return xchacha20poly1305(key, nonce, aad).decrypt(data);
}

/** Шифрует манифест случайным nonce (манифест меняется каждый коммит). */
export function encryptManifest(
  key: Uint8Array,
  vaultId: string,
  json: Uint8Array,
): { hash: string; bytes: Uint8Array } {
  const nonce = randomBytes(24);
  const aad = utf8ToBytes(`${AAD_MANIFEST}:${vaultId}`);
  const ct = xchacha20poly1305(key, nonce, aad).encrypt(json);
  const packed = new Uint8Array(24 + ct.length);
  packed.set(nonce, 0);
  packed.set(ct, 24);
  return { hash: sha256Hex(packed), bytes: packed };
}

/** Расшифровывает манифест. */
export function decryptManifest(key: Uint8Array, vaultId: string, data: Uint8Array): Uint8Array {
  if (data.length <= 24) throw new Error("manifest is damaged");
  const nonce = data.slice(0, 24);
  const aad = utf8ToBytes(`${AAD_MANIFEST}:${vaultId}`);
  return xchacha20poly1305(key, nonce, aad).decrypt(data.slice(24));
}

/** Нормализует фразу восстановления: регистр, пробелы, юникод. */
export function normalizeMnemonic(raw: string): string {
  return raw
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
