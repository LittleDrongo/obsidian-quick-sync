/**
 * Проверка подключения без Obsidian: разбор ссылки, выбор ключа и проверка
 * ключа по голове хранилища.
 * Запуск: npm run test:pair (см. package.json).
 */
import type { Api } from "../src/api";
import { encryptManifest, manifestKey, toB64Url } from "../src/crypto";
import { t } from "../src/i18n";
import { chooseMasterKey, parsePairLink, verifyMasterKey } from "../src/pair";

const VAULT_ID = "vault-1";
const KEY = new Uint8Array(32).fill(3);
const OTHER_KEY = new Uint8Array(32).fill(9);

let failed = 0;

function check(name: string, condition: boolean, details?: unknown): void {
  if (condition) {
    console.log("ok   " + name);
    return;
  }
  failed++;
  console.error("FAIL " + name, details ?? "");
}

function throws(name: string, fn: () => unknown, expected: string): void {
  try {
    fn();
    check(name, false, "исключения не было");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    check(name, message === expected, message);
  }
}

const link = (query: string, hash = ""): string => `https://sync.test/pair?${query}${hash}`;

// 1. Полная ссылка: ключ лежит во фрагменте и не попадает в параметры.
{
  const raw = link(`v=${VAULT_ID}&t=invite-token`, `#k=${toB64Url(KEY)}`);
  const parsed = parsePairLink(raw);
  check("1: id хранилища", parsed.vaultId === VAULT_ID, parsed.vaultId);
  check("1: токен приглашения", parsed.invite === "invite-token", parsed.invite);
  check("1: адрес сервера", parsed.serverUrl === "https://sync.test", parsed.serverUrl);
  check("1: ключ из фрагмента", parsed.key?.length === 32 && parsed.key[0] === 3);
}

// 2. Ссылку можно вставить без схемы.
{
  const parsed = parsePairLink(link(`v=${VAULT_ID}&t=invite`, `#k=${toB64Url(KEY)}`).replace("https://", ""));
  check("2: схема подставлена", parsed.serverUrl === "https://sync.test", parsed.serverUrl);
}

// 3. Ошибки разбора говорят, что делать.
throws("3: пустая ссылка", () => parsePairLink("  "), t("pair.errEmptyLink"));
throws("3: мусор вместо ссылки", () => parsePairLink("не ссылка вовсе"), t("pair.errBadLink"));
throws("3: нет параметров", () => parsePairLink(link("x=1")), t("pair.errNoParams"));
throws(
  "3: ключ не 32 байта",
  () => parsePairLink(link(`v=${VAULT_ID}&t=invite`, "#k=AAAA")),
  t("pair.errBadKey"),
);

// 4. Ссылка с ключом: ключ берём из неё, новый не создаём.
{
  const parsed = parsePairLink(link(`v=${VAULT_ID}&t=invite`, `#k=${toB64Url(KEY)}`));
  const { key, created } = chooseMasterKey(parsed, { vault_id: VAULT_ID, name: "v", has_key: true, kdf: "", expires_at: "" });
  check("4: ключ из ссылки", key[0] === 3 && key.length === 32);
  check("4: отметка «создан» не выставлена", created === false);
}

// 5. Пустое хранилище без ключа: ключ создаётся здесь.
{
  const parsed = parsePairLink(link(`v=${VAULT_ID}&t=invite`));
  const first = chooseMasterKey(parsed, { vault_id: VAULT_ID, name: "v", has_key: false, requires_key: false, kdf: "", expires_at: "" });
  check("5: новый ключ на 32 байта", first.key.length === 32, first.key.length);
  check("5: отметка «создан»", first.created === true);
  const second = chooseMasterKey(parsed, { vault_id: VAULT_ID, name: "v", has_key: false, requires_key: false, kdf: "", expires_at: "" });
  check("5: ключи разные", first.key.some((byte, i) => byte !== second.key[i]));
}

// 6. Главная регрессия: ссылка без ключа для хранилища, где ключ уже есть.
throws(
  "6: ключ уже есть — второй не создаём",
  () =>
    chooseMasterKey(parsePairLink(link(`v=${VAULT_ID}&t=invite`)), {
      vault_id: VAULT_ID,
      name: "v",
      has_key: false,
      requires_key: true,
      kdf: "",
      expires_at: "",
    }),
  t("pair.errLinkWithoutKey"),
);

// 7. Старый сервер не шлёт requires_key: остаётся прежний признак has_key.
throws(
  "7: старый сервер, конверт ключа",
  () =>
    chooseMasterKey(parsePairLink(link(`v=${VAULT_ID}&t=invite`)), {
      vault_id: VAULT_ID,
      name: "v",
      has_key: true,
      kdf: "",
      expires_at: "",
    }),
  t("pair.errLinkWithoutKey"),
);
{
  const parsed = parsePairLink(link(`v=${VAULT_ID}&t=invite`));
  const created = chooseMasterKey(parsed, { vault_id: VAULT_ID, name: "v", has_key: false, kdf: "", expires_at: "" });
  check("7: старый сервер, пустое хранилище", created.key.length === 32 && created.created === true);
}

// 8. Проверка ключа по голове хранилища: свой ключ проходит, чужой — нет.
async function fakeApi(manifestBytes: Uint8Array, manifestHash: string): Promise<Api> {
  return {
    head: async () => ({ commit: "c1", manifest: manifestHash, parents: [] }),
    getBlob: async () => manifestBytes,
  } as unknown as Api;
}

{
  const json = new TextEncoder().encode(JSON.stringify({ v: 1, files: {} }));
  const sealed = encryptManifest(manifestKey(KEY), VAULT_ID, json);
  const api = await fakeApi(sealed.bytes, sealed.hash);

  await verifyMasterKey(api, VAULT_ID, KEY);
  check("8: свой ключ проходит", true);

  try {
    await verifyMasterKey(api, VAULT_ID, OTHER_KEY);
    check("8: чужой ключ отклонён", false, "ошибки не было");
  } catch (error) {
    check(
      "8: чужой ключ отклонён",
      error instanceof Error && error.message === t("pair.errKeyMismatch"),
      error instanceof Error ? error.message : String(error),
    );
  }
}

// 9. Пустая голова: проверять нечего, подключение не ломаем.
{
  const api = {
    head: async () => ({ commit: "", manifest: "", parents: [] }),
    getBlob: async () => {
      throw new Error("не должно вызываться");
    },
  } as unknown as Api;
  await verifyMasterKey(api, VAULT_ID, KEY);
  check("9: пустое хранилище проходит проверку", true);
}

if (failed > 0) {
  console.error(`провалено проверок: ${failed}`);
  process.exit(1);
}
console.log("все проверки подключения прошли");
