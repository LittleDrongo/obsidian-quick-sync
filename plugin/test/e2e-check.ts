/**
 * Сквозная проверка протокола против живого сервера.
 * Запуск: QS_URL=http://127.0.0.1:8095 node .tmp/e2e-check.cjs
 *
 * Повторяет то, что делает плагин: спаривание, шифрование, коммит,
 * расхождение головы, union-мерж двух устройств.
 */
import {
  blobKey,
  decryptBlob,
  decryptManifest,
  defaultKdf,
  deriveKek,
  encryptBlob,
  encryptManifest,
  manifestKey,
  parseKdf,
  randomBytes,
  sha256Hex,
  toB64,
  unwrapMaster,
  wrapMaster,
} from "../src/crypto";
import { mergeText } from "../src/merge";
import type { Envelope, Manifest } from "../src/types";

const BASE = process.env.QS_URL ?? "http://127.0.0.1:8095";
const PASSWORD = "test-password-123";
let cookie = "";
let failed = 0;

function check(name: string, condition: boolean, details?: unknown): void {
  if (condition) {
    console.log("ok   " + name);
    return;
  }
  failed++;
  console.error("FAIL " + name, details ?? "");
}

async function http(
  path: string,
  init: RequestInit & { json?: unknown } = {},
): Promise<{ status: number; body: any; bytes?: Uint8Array }> {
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
  const buffer = new Uint8Array(await response.arrayBuffer());
  let parsed: any = null;
  if (buffer.length > 0) {
    try {
      parsed = JSON.parse(new TextDecoder().decode(buffer));
    } catch {
      parsed = null;
    }
  }
  return { status: response.status, body: parsed, bytes: buffer };
}

async function upload(vaultId: string, token: string, bytes: Uint8Array): Promise<string> {
  const hash = sha256Hex(bytes);
  const response = await http(`/api/v1/vaults/${vaultId}/blobs/${hash}`, {
    method: "PUT",
    body: bytes,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
  });
  if (response.status !== 201) throw new Error(`upload ${hash}: ${response.status}`);
  return hash;
}

async function download(vaultId: string, token: string, hash: string): Promise<Uint8Array> {
  const response = await http(`/api/v1/vaults/${vaultId}/blobs/${hash}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status !== 200) throw new Error(`download ${hash}: ${response.status}`);
  return response.bytes!;
}

interface Device {
  token: string;
  master: Uint8Array;
}

async function pairDevice(vaultId: string, deviceName: string): Promise<Device> {
  const inviteResponse = await http(`/api/v1/vaults/${vaultId}/invites`, { method: "POST" });
  const invite = inviteResponse.body.token as string;

  const keyResponse = await http(`/api/v1/public/vaults/${vaultId}/key?t=${invite}`);
  let master: Uint8Array;
  let payload: Record<string, string>;

  if (keyResponse.status === 200) {
    const kdf = parseKdf(keyResponse.body.kdf);
    const kek = await deriveKek(PASSWORD, kdf);
    master = unwrapMaster(JSON.parse(keyResponse.body.key_envelope) as Envelope, kek);
    payload = { invite, device_name: deviceName, kdf: "", key_envelope: "" };
  } else {
    const kdf = defaultKdf();
    const kek = await deriveKek(PASSWORD, kdf);
    master = randomBytes(32);
    const envelope = wrapMaster(master, kek);
    payload = {
      invite,
      device_name: deviceName,
      kdf: JSON.stringify(kdf),
      key_envelope: JSON.stringify(envelope),
      recovery_envelope: JSON.stringify(wrapMaster(master, kek, true)),
    };
  }

  const paired = await http("/api/v1/pair", { method: "POST", json: payload });
  if (paired.status !== 201) throw new Error(`pair: ${paired.status} ${JSON.stringify(paired.body)}`);
  return { token: paired.body.device_token as string, master };
}

async function commitManifest(
  vaultId: string,
  token: string,
  master: Uint8Array,
  manifest: Manifest,
  parents: string[],
): Promise<{ id: string; status: number; head?: string }> {
  const sealed = encryptManifest(manifestKey(master), vaultId, new TextEncoder().encode(JSON.stringify(manifest)));
  await upload(vaultId, token, sealed.bytes);
  const response = await http(`/api/v1/vaults/${vaultId}/commits`, {
    method: "POST",
    json: {
      id: crypto.randomUUID(),
      parents,
      manifest: sealed.hash,
      stats: { files: Object.keys(manifest.files).length },
      bytes_added: sealed.bytes.length,
    },
    headers: { Authorization: `Bearer ${token}` },
  });
  return { id: response.body?.commit?.id ?? "", status: response.status, head: response.body?.head };
}

async function loadManifest(vaultId: string, token: string, master: Uint8Array, commitId: string): Promise<Manifest> {
  const commit = await http(`/api/v1/vaults/${vaultId}/commits/${commitId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const blob = await download(vaultId, token, commit.body.commit.manifest);
  const json = decryptManifest(manifestKey(master), vaultId, blob);
  return JSON.parse(new TextDecoder().decode(json)) as Manifest;
}

async function main(): Promise<void> {
  // 1. Панель: первый запуск и хранилище.
  const setup = await http("/setup", {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email: "e2e@test", password: "panel-password-1" }).toString(),
  });
  if (setup.status !== 200 && setup.status !== 303) {
    const login = await http("/login", {
      method: "POST",
      redirect: "manual",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ email: "e2e@test", password: "panel-password-1" }).toString(),
    });
    check("вход в панель", login.status === 303, login.status);
  } else {
    check("первый администратор", true);
  }

  const vault = await http("/api/v1/vaults", { method: "POST", json: { name: "E2E" } });
  check("хранилище создано", vault.status === 201, vault.body);
  const vaultId: string = vault.body.vault.id;

  // 2. Устройство A.
  const deviceA = await pairDevice(vaultId, "A");
  check("устройство A спарено", Boolean(deviceA.token));

  const filePath = "Заметки/Список книг.md";
  const contentA = "1. Дюна\n2. Солярис\n";
  const bytesA = new TextEncoder().encode(contentA);
  const hashA = sha256Hex(bytesA);
  const plainManifestA: Manifest = {
    v: 1,
    files: { [filePath]: { h: hashA, s: bytesA.length, m: Date.now() } },
  };

  const encryptedA = encryptBlob(blobKey(deviceA.master), vaultId, hashA, bytesA);
  await upload(vaultId, deviceA.token, encryptedA.bytes);
  const commitA = await commitManifest(vaultId, deviceA.token, deviceA.master, plainManifestA, []);
  check("первый коммит", commitA.status === 201, commitA.status);

  // 3. Устройство B: получает тот же ключ и тот же файл.
  const deviceB = await pairDevice(vaultId, "B");
  check(
    "ключ A и B совпадает",
    toB64(deviceA.master) === toB64(deviceB.master),
  );

  const manifestForB = await loadManifest(vaultId, deviceB.token, deviceB.master, commitA.id);
  check("B видит тот же файл", manifestForB.files[filePath]?.h === hashA, manifestForB.files);

  const backToB = decryptBlob(blobKey(deviceB.master), vaultId, hashA, await download(vaultId, deviceB.token, encryptedA.hash));
  check("B расшифровал содержимое", new TextDecoder().decode(backToB) === contentA);

  // 4. Конфликт: A и B дописывают разные книги от одной базы.
  const contentA2 = contentA + "3. Пикник на обочине\n";
  const contentB2 = contentA + "3. Мастер и Маргарита\n";
  const bytesA2 = new TextEncoder().encode(contentA2);
  const bytesB2 = new TextEncoder().encode(contentB2);
  const hashA2 = sha256Hex(bytesA2);
  const hashB2 = sha256Hex(bytesB2);

  const encryptedA2 = encryptBlob(blobKey(deviceA.master), vaultId, hashA2, bytesA2);
  await upload(vaultId, deviceA.token, encryptedA2.bytes);
  const commitA2 = await commitManifest(vaultId, deviceA.token, deviceA.master, {
    v: 1,
    files: { [filePath]: { h: hashA2, s: bytesA2.length, m: Date.now() } },
  }, [commitA.id]);
  check("A закоммитил вторую книгу", commitA2.status === 201, commitA2.status);

  // B пытается закоммитить от старой головы — сервер обязан отказать.
  const stale = await commitManifest(vaultId, deviceB.token, deviceB.master, {
    v: 1,
    files: { [filePath]: { h: hashB2, s: bytesB2.length, m: Date.now() } },
  }, [commitA.id]);
  check("устаревшая голова отвергнута", stale.status === 409, stale.status);
  check("в ответе актуальная голова", stale.head === commitA2.id, stale.head);

  // B мержит: база + своя версия + версия A (union).
  const outcome = mergeText(contentA, contentB2, contentA2);
  check("union без конфликта", !outcome.conflict && outcome.union);
  check("в мерже обе книги", outcome.text.includes("Пикник") && outcome.text.includes("Мастер"));

  const mergedBytes = new TextEncoder().encode(outcome.text);
  const mergedHash = sha256Hex(mergedBytes);
  const encryptedMerged = encryptBlob(blobKey(deviceB.master), vaultId, mergedHash, mergedBytes);
  await upload(vaultId, deviceB.token, encryptedMerged.bytes);
  const mergedCommit = await commitManifest(vaultId, deviceB.token, deviceB.master, {
    v: 1,
    files: { [filePath]: { h: mergedHash, s: mergedBytes.length, m: Date.now() } },
  }, [commitA.id, commitA2.id]);
  check("merge-коммит принят", mergedCommit.status === 201, mergedCommit.status);

  // 5. A забирает результат.
  const mergedManifest = await loadManifest(vaultId, deviceA.token, deviceA.master, mergedCommit.id);
  const finalBytes = decryptBlob(
    blobKey(deviceA.master),
    vaultId,
    mergedManifest.files[filePath].h,
    await download(vaultId, deviceA.token, encryptedMerged.hash),
  );
  const finalText = new TextDecoder().decode(finalBytes);
  check("A получил обе книги", finalText.includes("Пикник") && finalText.includes("Мастер"), finalText);

  const journal = await http(`/api/v1/vaults/${vaultId}/journal`, { headers: {} });
  check("журнал доступен", journal.status === 200 && Array.isArray(journal.body.commits), journal.status);

  if (failed > 0) {
    console.error(`\n${failed} проверок провалено`);
    process.exit(1);
  }
  console.log("\nсквозная проверка пройдена");
}

await main();
