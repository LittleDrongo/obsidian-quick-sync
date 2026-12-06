/**
 * Проверка движка синхронизации без Obsidian: кэш адресов блобов, потерянный
 * блоб и поведение при неудачной загрузке.
 * Запуск: npm run test:sync (см. package.json).
 */
import { ApiError } from "../src/api";
import {
  blobKey,
  encryptBlob,
  encryptManifest,
  manifestKey,
  sha256Hex,
  toB64,
} from "../src/crypto";
import { SyncEngine } from "../src/sync";
import { t } from "../src/i18n";
import { DEFAULT_SETTINGS, type FileEntry, type HeadResponse, type Manifest, type QuickSyncSettings, type SyncReport } from "../src/types";
import type QuickSyncPlugin from "../src/main";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const decode = (data: Uint8Array): string => new TextDecoder().decode(data);
const VAULT_ID = "vault-1";
const MASTER = new Uint8Array(32).fill(7);

// Движок пользуется window.setTimeout; в node его нет.
(globalThis as unknown as { window: typeof globalThis }).window = globalThis;

let failed = 0;

function check(name: string, condition: boolean, details?: unknown): void {
  if (condition) {
    console.log("ok   " + name);
    return;
  }
  failed++;
  console.error("FAIL " + name, details ?? "");
}

/** Файловая система хранилища — ровно те методы, что зовёт скан. */
class MemoryVault {
  files = new Map<string, Uint8Array>();
  mtimes = new Map<string, number>();
  clock = 1_700_000_000_000;

  put(path: string, text: string): void {
    this.files.set(path, encode(text));
    this.clock += 1000;
    this.mtimes.set(path, this.clock);
  }

  text(path: string): string {
    const data = this.files.get(path);
    return data ? decode(data) : "";
  }

  mtime(path: string): number {
    return this.mtimes.get(path) ?? 0;
  }

  async list(dir: string): Promise<{ files: string[]; folders: string[] }> {
    const files: string[] = [];
    const folders = new Set<string>();
    const prefix = dir ? dir + "/" : "";
    for (const path of this.files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash < 0) files.push(path);
      else folders.add(prefix + rest.slice(0, slash));
    }
    return { files, folders: [...folders] };
  }

  async stat(path: string): Promise<{ type: "file"; size: number; mtime: number } | null> {
    const data = this.files.get(path);
    if (!data) return null;
    return { type: "file", size: data.length, mtime: this.mtime(path) };
  }

  async readBinary(path: string): Promise<ArrayBuffer> {
    const data = this.files.get(path);
    if (!data) throw new Error("нет файла: " + path);
    return new Uint8Array(data).buffer;
  }

  async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
    this.files.set(path, new Uint8Array(data.slice(0)));
    this.clock += 1000;
    this.mtimes.set(path, this.clock);
  }

  async exists(path: string): Promise<boolean> {
    if (this.files.has(path)) return true;
    for (const key of this.files.keys()) if (key.startsWith(path + "/")) return true;
    return false;
  }

  async remove(path: string): Promise<void> {
    this.files.delete(path);
    this.mtimes.delete(path);
  }

  async mkdir(): Promise<void> {
    // Плоских путей достаточно: каталоги в тестах не проверяются.
  }
}

/** Сервер в памяти: блобы, коммиты, голова и сбой загрузки по требованию. */
class MemoryServer {
  blobs = new Map<string, Uint8Array>();
  commits = new Map<string, { id: string; parents: string[]; manifest: string }>();
  headCommit = "";
  puts: string[] = [];
  failPut: string | null = null;

  async head(_vaultId: string, _since: string, _wait = 0): Promise<HeadResponse> {
    const commit = this.commits.get(this.headCommit);
    return {
      commit: this.headCommit,
      manifest: commit?.manifest ?? "",
      parents: commit?.parents ?? [],
    };
  }

  async commit(_vaultId: string, id: string) {
    const commit = this.commits.get(id);
    if (!commit) throw new ApiError(404, "коммит не найден");
    return {
      id: commit.id,
      vault_id: VAULT_ID,
      parents: commit.parents,
      manifest: commit.manifest,
      stats: {},
      bytes_added: 0,
      device: "тест",
      created_at: new Date().toISOString(),
    };
  }

  async missing(_vaultId: string, hashes: string[]): Promise<string[]> {
    return hashes.filter((hash) => !this.blobs.has(hash));
  }

  async getBlob(_vaultId: string, hash: string): Promise<Uint8Array> {
    const data = this.blobs.get(hash);
    if (!data) throw new ApiError(404, "блоб не найден");
    return data;
  }

  async putBlob(_vaultId: string, hash: string, data: Uint8Array): Promise<void> {
    if (this.failPut === hash) {
      this.failPut = null;
      throw new ApiError(500, "тест: загрузка оборвалась");
    }
    this.blobs.set(hash, data);
    this.puts.push(hash);
  }

  async createCommit(
    _vaultId: string,
    payload: { id: string; parents: string[]; manifest: string },
  ) {
    if (!this.blobs.has(payload.manifest)) throw new ApiError(400, "манифест не загружен");
    this.commits.set(payload.id, {
      id: payload.id,
      parents: payload.parents,
      manifest: payload.manifest,
    });
    this.headCommit = payload.id;
    return {
      id: payload.id,
      vault_id: VAULT_ID,
      parents: payload.parents,
      manifest: payload.manifest,
      stats: {},
      bytes_added: 0,
      device: "тест",
      created_at: new Date().toISOString(),
    };
  }
}

function settingsFor(overrides: Partial<QuickSyncSettings> = {}): QuickSyncSettings {
  return {
    ...DEFAULT_SETTINGS,
    serverUrl: "http://test",
    vaultId: VAULT_ID,
    deviceToken: "token",
    masterKey: toB64(MASTER),
    ...overrides,
  };
}

async function runCycle(settings: QuickSyncSettings, vault: MemoryVault, server: MemoryServer) {
  let report: SyncReport | null = null;
  const plugin = {
    settings,
    app: { vault: { adapter: vault } },
    api: () => server,
    masterKeyBytes: () => MASTER,
    setStatus: () => {},
    reportSync: (value: SyncReport) => {
      report = value;
    },
    saveSettings: async () => {},
  };
  const engine = new SyncEngine(plugin as unknown as QuickSyncPlugin);
  // Ожидаемые ошибки проверяются ниже; в выводе они только мешают.
  const log = { error: console.error, warn: console.warn };
  console.error = () => {};
  console.warn = () => {};
  try {
    await engine.run("тест");
  } finally {
    console.error = log.error;
    console.warn = log.warn;
  }
  return report as SyncReport | null;
}

/** Запись манифеста и адрес её блоба для указанного текста. */
function entryFor(text: string): { entry: FileEntry; bytes: Uint8Array } {
  const data = encode(text);
  const hash = sha256Hex(data);
  const sealed = encryptBlob(blobKey(MASTER), VAULT_ID, hash, data);
  return { entry: { h: hash, s: data.length, m: 1, b: sealed.hash }, bytes: sealed.bytes };
}

/** Манифест, зашифрованный как на устройстве. */
function sealManifest(files: Record<string, FileEntry>): { manifest: Manifest; hash: string; bytes: Uint8Array } {
  const manifest: Manifest = { v: 1, files };
  const json = encode(JSON.stringify(manifest));
  const sealed = encryptManifest(manifestKey(MASTER), VAULT_ID, json);
  return { manifest, hash: sealed.hash, bytes: sealed.bytes };
}

// 1. Главная регрессия: адрес блоба лежит в кэше, но загрузка когда-то не
// доехала до сервера. Старый код верил кэшу и коммитил ссылку в пустоту.
{
  const vault = new MemoryVault();
  vault.put("note.md", "заметка");
  const { entry } = entryFor("заметка");
  entry.m = vault.mtime("note.md");
  const server = new MemoryServer();
  server.headCommit = "c1";
  const settings = settingsFor({
    baseCommit: "c1",
    baseManifest: { v: 1, files: { "note.md": { ...entry } } },
    cache: { "note.md": { ...entry } },
  });

  const report = await runCycle(settings, vault, server);
  check("1: блоб догружен по адресу из кэша", server.blobs.has(entry.b ?? ""));
  check("1: цикл без предупреждений", report?.warnings === 0, report);
  check("1: база не сдвинулась без изменений", settings.baseCommit === "c1", settings.baseCommit);
  check("1: лишний коммит не создан", server.commits.size === 0, [...server.commits.keys()]);
}

// 2. Оборванная загрузка не должна оставлять адрес в кэше: иначе следующий
// цикл поверит ему и закоммитит ссылку на несуществующий блоб.
{
  const vault = new MemoryVault();
  vault.put("note.md", "черновик");
  const { entry } = entryFor("черновик");
  const server = new MemoryServer();
  server.failPut = entry.b ?? "";
  const settings = settingsFor();

  const failedReport = await runCycle(settings, vault, server);
  check("2: первая попытка сорвалась", failedReport === null && settings.lastError !== "", {
    report: failedReport,
    error: settings.lastError,
  });
  check("2: адрес не попал в кэш", !settings.cache["note.md"]?.b, settings.cache["note.md"]);

  const report = await runCycle(settings, vault, server);
  check("2: повторная попытка загрузила блоб", server.blobs.has(entry.b ?? ""));
  check("2: коммит создан", report?.changed === true, report);
  check("2: кэш помнит подтверждённый адрес", settings.cache["note.md"]?.b === entry.b);
}

// 3. Файл в голове сервера ссылается на потерянный блоб, локальной копии нет.
// Цикл не должен падать и не должен рассылать удаление файла другим.
{
  const vault = new MemoryVault();
  vault.put("other.md", "своя заметка");
  const { entry } = entryFor("потерянный файл");
  const remote = sealManifest({ "gone.md": { ...entry } });
  const server = new MemoryServer();
  server.blobs.set(remote.hash, remote.bytes);
  server.commits.set("c3", { id: "c3", parents: [], manifest: remote.hash });
  server.headCommit = "c3";
  const settings = settingsFor();

  const report = await runCycle(settings, vault, server);
  check("3: цикл не упал", settings.lastError === "", settings.lastError);
  check("3: потерянный блоб посчитан", report?.warnings === 1, report);
  check("3: база не сдвинулась", settings.baseCommit === "", settings.baseCommit);
  check("3: удаление не отправлено", server.commits.size === 1, [...server.commits.keys()]);
  check("3: остальные файлы на месте", vault.text("other.md") === "своя заметка", vault.text("other.md"));
  check("3: файл без блоба не создан", !vault.files.has("gone.md"));
}

// 4. Здоровое облако: файл скачивается, база догоняет голову.
{
  const vault = new MemoryVault();
  const { entry, bytes } = entryFor("из облака");
  const remote = sealManifest({ "ok.md": { ...entry } });
  const server = new MemoryServer();
  server.blobs.set(entry.b ?? "", bytes);
  server.blobs.set(remote.hash, remote.bytes);
  server.commits.set("c4", { id: "c4", parents: [], manifest: remote.hash });
  server.headCommit = "c4";
  const settings = settingsFor();

  const report = await runCycle(settings, vault, server);
  check("4: файл скачан", vault.text("ok.md") === "из облака", vault.text("ok.md"));
  check("4: база догнала голову", settings.baseCommit === "c4", settings.baseCommit);
  check("4: без предупреждений", report?.warnings === 0, report);
  check("4: лишний коммит не создан", server.commits.size === 1, [...server.commits.keys()]);
}

// 5. Голова зашифрована другим ключом: цикл должен сказать про ключ, а не
// вывалить техническое «invalid tag», которое пользователю ничего не объясняет.
{
  const vault = new MemoryVault();
  vault.put("note.md", "заметка");
  const other = new Uint8Array(32).fill(9);
  const json = encode(JSON.stringify({ v: 1, files: {} }));
  const sealed = encryptManifest(manifestKey(other), VAULT_ID, json);
  const server = new MemoryServer();
  server.blobs.set(sealed.hash, sealed.bytes);
  server.commits.set("c5", { id: "c5", parents: [], manifest: sealed.hash });
  server.headCommit = "c5";
  const settings = settingsFor();

  const report = await runCycle(settings, vault, server);
  check("5: цикл не прошёл", report === null, report);
  check("5: ошибка про ключ", settings.lastError === t("sync.badKey"), settings.lastError);
  check(
    "5: техническое invalid tag не всплыло",
    !settings.lastError.includes("invalid tag"),
    settings.lastError,
  );
  check("5: коммит не создан", server.commits.size === 1, [...server.commits.keys()]);
}

// 6. Единственное изменение — удаление файла. Раньше такой цикл считал, что
// «ничего не изменилось»: удаление уезжало на другие устройства только
// вместе с какой-нибудь другой правкой.
{
  const vault = new MemoryVault();
  vault.put("keep.md", "остаётся");
  const keep = entryFor("остаётся");
  const gone = entryFor("удалённая заметка");
  keep.entry.m = vault.mtime("keep.md");

  const base: Manifest = {
    v: 1,
    files: { "keep.md": { ...keep.entry }, "gone.md": { ...gone.entry } },
  };
  const server = new MemoryServer();
  server.commits.set("c6", { id: "c6", parents: [], manifest: "a".repeat(64) });
  server.headCommit = "c6";
  const settings = settingsFor({
    baseCommit: "c6",
    baseManifest: base,
    cache: { "keep.md": { ...keep.entry } },
  });

  const report = await runCycle(settings, vault, server);
  check("6: удаление закоммичено", report?.changed === true, report);
  check("6: удалённый файл не попал в новый манифест", !settings.baseManifest?.files["gone.md"], settings.baseManifest?.files);
  check("6: оставшийся файл на месте", settings.baseManifest?.files["keep.md"]?.h === keep.entry.h);
  check("6: в отчёте одно удаление", report?.deleted === 1, report);
  check("6: создан один коммит", server.commits.size === 2, [...server.commits.keys()]);
}

if (failed > 0) {
  console.error(`провалено проверок: ${failed}`);
  process.exit(1);
}
console.log("все проверки движка синхронизации прошли");
