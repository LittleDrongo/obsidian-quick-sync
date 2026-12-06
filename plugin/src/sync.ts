/**
 * Движок синхронизации: скан vault → мерж с облаком → загрузка → коммит.
 * Вся логика сравнения живёт здесь, сервер только хранит шифртекст.
 */
import { normalizePath } from "obsidian";
import { ApiError, HeadConflictError, type Api } from "./api";
import {
  blobKey,
  decryptBlob,
  decryptManifest,
  encryptBlob,
  encryptManifest,
  manifestKey,
  sha256Hex,
} from "./crypto";
import { t } from "./i18n";
import { hasBinaryExt, looksBinary, mergeText } from "./merge";
import { intervalMs, type FileEntry, type Manifest, type SyncReport } from "./types";
import type QuickSyncPlugin from "./main";

const MAX_FILE_BYTES = 200 * 1024 * 1024;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function decode(data: Uint8Array): string {
  return new TextDecoder("utf-8").decode(data);
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function sanitizeName(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, "-").slice(0, 60) || t("sync.deviceFallback");
}

/** Совпадает ли содержимое двух манифестов (по хэшам открытого текста). */
function sameContent(a: Record<string, FileEntry>, b: Record<string, FileEntry>): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  for (const key of keysA) {
    if (a[key]?.h !== b[key]?.h) return false;
  }
  return true;
}

/** Все ли записи манифеста знают адрес блоба. */
function hasBlobAddresses(manifest: Manifest): boolean {
  return Object.values(manifest.files).every((entry) => Boolean(entry.b));
}

/** Ответ сервера «блоба нет»: файл можно не скачать, но цикл ронять нельзя. */
function isMissingBlob(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

export class SyncEngine {
  /** Пока true, события vault игнорируются: мы сами пишем файлы. */
  suppress = false;

  private running = false;
  private queued: string | null = null;
  private timer: number | null = null;
  private periodicTimer: number | null = null;
  private polling = false;
  private stopped = false;
  /** Столько файлов не скачалось в прошлом цикле: long-poll не долбит сервер. */
  private lastWarnings = 0;

  constructor(private readonly plugin: QuickSyncPlugin) {}

  stop(): void {
    this.stopped = true;
    this.polling = false;
    this.clearPeriodic();
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * Перезапускает таймер автосинхронизации по настройкам.
   * Вызывается при загрузке, смене периода и после спаривания.
   */
  applyInterval(): void {
    this.clearPeriodic();
    if (this.stopped) return;
    const settings = this.plugin.settings;
    if (!settings.deviceToken) return;
    const ms = intervalMs(settings);
    if (ms <= 0) return;
    this.periodicTimer = window.setInterval(() => {
      void this.run("interval");
    }, ms);
  }

  private clearPeriodic(): void {
    if (this.periodicTimer !== null) {
      window.clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  /** Отложить синхронизацию — например, после правки файла. */
  schedule(reason: string, delay = 2500): void {
    if (this.stopped) return;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = null;
      void this.run(reason);
    }, delay);
  }

  /** Запустить цикл. Повторные вызовы складываются в один отложенный. */
  async run(reason: string): Promise<void> {
    if (this.stopped) return;
    if (!this.plugin.settings.deviceToken) return;
    if (this.running) {
      this.queued = reason;
      return;
    }
    this.running = true;
    this.plugin.setStatus(t("status.syncing"));
    try {
      let report: SyncReport | null = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          report = await this.syncOnce();
          break;
        } catch (error) {
          if (error instanceof HeadConflictError && attempt < 2) {
            await sleep(250);
            continue;
          }
          throw error;
        }
      }
      if (report) {
        this.plugin.settings.lastSync = Date.now();
        this.plugin.settings.lastError = "";
        this.lastWarnings = report.warnings;
        await this.plugin.saveSettings();
        this.plugin.reportSync(report);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.lastWarnings = 0;
      this.plugin.settings.lastError = message;
      await this.plugin.saveSettings();
      this.plugin.setStatus(t("status.error", { msg: message }), true);
      console.error("Quick Sync:", reason, error);
    } finally {
      this.running = false;
      if (this.queued) {
        const next = this.queued;
        this.queued = null;
        window.setTimeout(() => void this.run(next), 400);
      }
    }
  }

  /** Long-poll: узнаём об изменениях с других устройств. */
  startPolling(): void {
    if (this.polling || this.stopped || !this.plugin.settings.deviceToken) return;
    this.polling = true;
    void this.pollLoop();
  }

  private async pollLoop(): Promise<void> {
    while (this.polling && !this.stopped) {
      const settings = this.plugin.settings;
      if (!settings.deviceToken || !settings.autoPoll) {
        await sleep(5000);
        continue;
      }
      try {
        const head = await this.plugin.api().head(settings.vaultId, settings.baseCommit, 25);
        if (!this.polling || this.stopped) return;
        if (head.commit && head.commit !== this.plugin.settings.baseCommit) {
          await this.run("long-poll");
          // Ошибка или недокачанные файлы: не долбим сервер раз в секунду.
          if (this.plugin.settings.lastError || this.lastWarnings > 0) await sleep(30000);
        }
      } catch {
        await sleep(15000);
      }
    }
  }

  // ---------- основной цикл ----------

  private async syncOnce(): Promise<SyncReport> {
    const settings = this.plugin.settings;
    const api = this.plugin.api();
    const master = this.plugin.masterKeyBytes();
    if (!master) throw new Error(t("sync.noKey"));

    const bKey = blobKey(master);
    const mKey = manifestKey(master);

    const head = await api.head(settings.vaultId, "", 0);

    // Сервер потерял историю (хранилище пересоздали) — начинаем заново,
    // иначе коммит с несуществующим родителем будет вечно получать 409.
    if (!head.commit && settings.baseCommit) {
      settings.baseCommit = "";
      settings.baseManifest = null;
    }

    let remote: Manifest | null = null;
    if (head.commit && head.commit !== settings.baseCommit) {
      const commit = await api.commit(settings.vaultId, head.commit);
      remote = await this.loadManifest(commit.manifest, mKey);
    }

    const base: Manifest = settings.baseManifest ?? { v: 1, files: {} };
    const local = await this.scan();
    const files: Record<string, FileEntry> = { ...local.files };
    let conflicts = 0;
    let warnings = 0;

    if (remote) {
      this.suppress = true;
      try {
        const applied = await this.applyRemote(base, remote, local, files, api, bKey);
        conflicts = applied.conflicts;
        warnings = applied.warnings;
      } finally {
        this.suppress = false;
      }
    }

    // Локальные данные нужны и для адреса блоба: шифртекст детерминированный,
    // поэтому потерянный на сервере блоб можно загрузить заново, не трогая
    // файл. Заодно ловим файлы, изменившиеся после сканирования.
    const prepared = new Map<string, { entry: FileEntry; data: Uint8Array }>();
    const toUpload = new Map<string, { ctHash: string; bytes: Uint8Array }>();
    for (const [path, entry] of Object.entries(files)) {
      const data = await this.readLocal(path);
      if (!data) continue;
      const plain = sha256Hex(data);
      if (plain !== entry.h) {
        // Файл изменился после сканирования: обновляем запись, иначе манифест
        // сошлётся на блоб, которого никто не загрузит.
        const stat = await this.adapter().stat(path);
        entry.h = plain;
        entry.s = data.length;
        entry.m = stat?.mtime ?? Date.now();
        entry.b = undefined;
      }
      prepared.set(path, { entry, data });
      if (!entry.b) {
        const sealed = encryptBlob(bKey, settings.vaultId, entry.h, data);
        entry.b = sealed.hash;
        toUpload.set(path, { ctHash: sealed.hash, bytes: sealed.bytes });
      }
    }

    // Спрашиваем сервер про все адреса, а не только про новые. В кэше мог
    // остаться адрес от прерванной загрузки: коммит с такой ссылкой делает
    // файл нечитаемым на всех остальных устройствах.
    const addresses = new Set<string>();
    for (const entry of Object.values(files)) if (entry.b) addresses.add(entry.b);
    const missing = await this.missingBlobs(api, settings.vaultId, [...addresses]);

    let blobChanged = false;
    for (const [path, { entry, data }] of prepared) {
      if (!entry.b || !missing.has(entry.b) || toUpload.has(path)) continue;
      const sealed = encryptBlob(bKey, settings.vaultId, entry.h, data);
      if (sealed.hash !== entry.b) {
        // Кэш ссылался на другое содержимое: правим адрес и коммитим.
        entry.b = sealed.hash;
        blobChanged = true;
      }
      toUpload.set(path, { ctHash: sealed.hash, bytes: sealed.bytes });
    }

    let bytes = 0;
    const onServer = new Set<string>();
    for (const upload of toUpload.values()) {
      if (missing.has(upload.ctHash)) {
        await api.putBlob(settings.vaultId, upload.ctHash, upload.bytes);
        bytes += upload.bytes.length;
      }
      onServer.add(upload.ctHash);
    }
    // Кэш обновляем только после подтверждённой загрузки: иначе адрес,
    // которого нет на сервере, переживёт неудачный цикл и следующая
    // синхронизация поверит ему на слово.
    for (const [path, { entry }] of prepared) {
      if (!entry.b) continue;
      if (missing.has(entry.b) && !onServer.has(entry.b)) continue;
      settings.cache[path] = { h: entry.h, s: entry.s, m: entry.m, b: entry.b };
    }

    const changed = Object.entries(files).filter(
      ([path, entry]) => base.files[path]?.h !== entry.h,
    );
    // Удаление не попадает в changed: файла уже нет в files. Проверяем
    // пропавшие относительно базы пути отдельно, иначе цикл с одной лишь
    // очисткой считается пустым и удаление не уезжает на другие устройства.
    const removed = Object.keys(base.files).filter((path) => !files[path]);
    const headSame = head.commit === settings.baseCommit;
    // Манифесты до 0.5.2 не содержали адрес блоба (b). Такой снимок нужно
    // пересобрать, иначе другие устройства не смогут скачать файлы.
    const needsUpgrade = Object.values(base.files).some((entry) => !entry.b);
    if (headSame && changed.length === 0 && removed.length === 0 && !needsUpgrade && !blobChanged) {
      return {
        changed: false,
        files: Object.keys(files).length,
        added: 0,
        modified: 0,
        deleted: 0,
        conflicts,
        bytes,
        commitId: settings.baseCommit,
        warnings,
      };
    }

    // Часть облака скачать не удалось (блоб потерян). Базу не двигаем: иначе
    // следующий скан сочтёт недокачанный файл удалённым локально и разошлёт
    // это удаление другим устройствам.
    if (warnings > 0) {
      return {
        changed: false,
        files: Object.keys(files).length,
        added: 0,
        modified: 0,
        deleted: 0,
        conflicts,
        bytes,
        commitId: settings.baseCommit,
        warnings,
      };
    }

    // После слияния содержимое может совпасть с головой сервера — тогда
    // коммитить нечего, достаточно догнать голову. Без этой проверки два
    // устройства бесконечно отвечают друг другу пустыми merge-коммитами.
    if (remote && hasBlobAddresses(remote) && sameContent(files, remote.files)) {
      settings.baseCommit = head.commit;
      settings.baseManifest = remote;
      return {
        changed: false,
        files: Object.keys(files).length,
        added: 0,
        modified: 0,
        deleted: 0,
        conflicts,
        bytes,
        commitId: head.commit,
        warnings,
      };
    }

    const manifest: Manifest = { v: 1, files };
    const sealed = encryptManifest(mKey, settings.vaultId, encode(JSON.stringify(manifest)));
    await api.putBlob(settings.vaultId, sealed.hash, sealed.bytes);

    const parents: string[] = [];
    if (settings.baseCommit) parents.push(settings.baseCommit);
    if (head.commit && head.commit !== settings.baseCommit) parents.push(head.commit);

    const added = Object.keys(files).filter((p) => !base.files[p]).length;
    const deleted = removed.length;
    const modified = changed.length - added;

    const commit = await api.createCommit(settings.vaultId, {
      id: newId(),
      parents,
      manifest: sealed.hash,
      stats: {
        files: Object.keys(files).length,
        added,
        modified,
        deleted,
        conflicts,
        bytes,
      },
      bytes_added: bytes,
    });

    settings.baseCommit = commit.id;
    settings.baseManifest = manifest;

    return {
      changed: true,
      files: Object.keys(files).length,
      added,
      modified,
      deleted,
      conflicts,
      bytes,
      commitId: commit.id,
      warnings,
    };
  }

  /** Применяет изменения из облака: скачивает, удаляет, мержит. */
  private async applyRemote(
    base: Manifest,
    remote: Manifest,
    local: Manifest,
    files: Record<string, FileEntry>,
    api: Api,
    bKey: Uint8Array,
  ): Promise<{ conflicts: number; warnings: number }> {
    let conflicts = 0;
    let warnings = 0;
    const paths = new Set([...Object.keys(base.files), ...Object.keys(remote.files)]);

    for (const path of paths) {
      const b = base.files[path];
      const r = remote.files[path];
      const l = local.files[path];

      try {
        // В облаке ничего не менялось — оставляем локальное как есть.
        if (r?.h === b?.h && Boolean(r) === Boolean(b)) continue;

        const localChanged = l?.h !== b?.h;

        // Только облако изменилось.
        if (!localChanged) {
          if (!r) {
            await this.removeLocal(path);
            delete files[path];
          } else {
            const data = await this.fetchPlain(api, r, bKey);
            files[path] = await this.writeDownloaded(path, data, r);
          }
          continue;
        }

        // Обе стороны, но одна удалила.
        if (!r && l) continue; // изменён локально, удалён в облаке → воскрешаем
        if (r && !l) {
          const data = await this.fetchPlain(api, r, bKey);
          files[path] = await this.writeDownloaded(path, data, r);
          continue;
        }
        if (!r && !l) {
          delete files[path];
          continue;
        }
        if (r && l && r.h === l.h) continue;

        // Обе стороны изменили файл — мержим.
        const localData = await this.readLocal(path);
        if (!localData) {
          const data = await this.fetchPlain(api, r, bKey);
          files[path] = await this.writeDownloaded(path, data, r);
          continue;
        }
        const remoteData = await this.fetchPlain(api, r, bKey);

        const binary = hasBinaryExt(path) || looksBinary(localData) || looksBinary(remoteData);
        if (binary) {
          const copyPath = await this.conflictPath(path);
          files[copyPath] = await this.writeLocal(copyPath, remoteData);
          conflicts++;
          continue;
        }

        const baseData = b ? await this.tryFetchPlain(api, b, bKey) : null;
        if (!baseData) {
          // Общего предка нет (первая синхронизация устройства или старая
          // история без адресов блобов): построчно сливать не с чем, поэтому
          // сохраняем обе версии — данные не теряются.
          const copyPath = await this.conflictPath(path);
          files[copyPath] = await this.writeLocal(copyPath, remoteData);
          conflicts++;
          continue;
        }

        const outcome = mergeText(decode(baseData), decode(localData), decode(remoteData));

        if (!outcome.conflict) {
          files[path] = await this.writeLocal(path, encode(outcome.text));
          continue;
        }

        // Настоящий конфликт: локальный файл не трогаем, удалённый — копией.
        const copyPath = await this.conflictPath(path);
        files[copyPath] = await this.writeLocal(copyPath, remoteData);
        conflicts++;
      } catch (error) {
        if (!isMissingBlob(error)) throw error;
        // Блоб потерян на сервере. Ронять весь цикл нельзя: одно потерянное
        // вложение иначе блокирует синхронизацию навсегда. Локальную версию
        // оставляем, ссылку из облака не теряем — файл может найтись на
        // другом устройстве.
        warnings++;
        console.warn(
          "Quick Sync: блоб не найден на сервере",
          path,
          error instanceof Error ? error.message : String(error),
        );
        if (!l && r) files[path] = r;
      }
    }

    return { conflicts, warnings };
  }

  // ---------- файлы ----------

  private adapter() {
    return this.plugin.app.vault.adapter;
  }

  private shouldSkip(path: string): boolean {
    // Любой сегмент, начинающийся с точки, — служебный: .obsidian, .trash,
    // .git, .github-sync-backup и подобные бэкапы. Синхронизировать их нельзя:
    // внутри токены, ключи и целые копии vault.
    for (const segment of path.split("/")) {
      if (segment.startsWith(".")) return true;
    }
    const excludes = this.plugin.settings.excludes
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    for (const pattern of excludes) {
      if (path === pattern || path.startsWith(pattern.replace(/\/$/, "") + "/")) return true;
      if (pattern.startsWith("*.") && path.endsWith(pattern.slice(1))) return true;
    }
    return false;
  }

  /** Полный скан vault с кэшем по size+mtime. */
  private async scan(): Promise<Manifest> {
    const adapter = this.adapter();
    const cached = this.plugin.settings.cache;
    const nextCache: Record<string, { h: string; s: number; m: number; b?: string }> = {};
    const files: Record<string, FileEntry> = {};

    const walk = async (dir: string): Promise<void> => {
      const listed = await adapter.list(dir);
      for (const file of listed.files) {
        const path = normalizePath(file);
        if (this.shouldSkip(path)) continue;
        const stat = await adapter.stat(path);
        if (!stat || stat.type !== "file") continue;
        const size = stat.size ?? 0;
        const mtime = stat.mtime ?? 0;
        if (size > MAX_FILE_BYTES) {
          console.warn("Quick Sync: пропущен большой файл", path, size);
          continue;
        }
        let hash = "";
        let blob = "";
        const known = cached[path];
        if (known && known.s === size && known.m === mtime) {
          hash = known.h;
          blob = known.b ?? "";
        }
        if (!hash) {
          const data = new Uint8Array(await adapter.readBinary(path));
          hash = sha256Hex(data);
        }
        files[path] = blob ? { h: hash, s: size, m: mtime, b: blob } : { h: hash, s: size, m: mtime };
        nextCache[path] = blob
          ? { h: hash, s: size, m: mtime, b: blob }
          : { h: hash, s: size, m: mtime };
      }
      for (const folder of listed.folders) {
        const path = normalizePath(folder);
        if (this.shouldSkip(path)) continue;
        await walk(path);
      }
    };

    await walk("");
    this.plugin.settings.cache = nextCache;
    return { v: 1, files };
  }

  private async readLocal(path: string): Promise<Uint8Array | null> {
    const adapter = this.adapter();
    if (!(await adapter.exists(path))) return null;
    return new Uint8Array(await adapter.readBinary(path));
  }

  private async writeLocal(path: string, data: Uint8Array): Promise<FileEntry> {
    const adapter = this.adapter();
    const dir = path.split("/").slice(0, -1).join("/");
    if (dir && !(await adapter.exists(dir))) {
      await adapter.mkdir(dir);
    }
    const copy = new Uint8Array(data.length);
    copy.set(data);
    await adapter.writeBinary(path, copy.buffer);
    const stat = await adapter.stat(path);
    return {
      h: sha256Hex(copy),
      s: copy.length,
      m: stat?.mtime ?? Date.now(),
    };
  }

  private async removeLocal(path: string): Promise<void> {
    const adapter = this.adapter();
    if (await adapter.exists(path)) await adapter.remove(path);
  }

  /** Записывает скачанный файл, сохраняя адрес блоба из манифеста. */
  private async writeDownloaded(
    path: string,
    data: Uint8Array,
    remote: FileEntry,
  ): Promise<FileEntry> {
    const entry = await this.writeLocal(path, data);
    // Шифртекст детерминированный: адрес из облака остаётся верным и после
    // записи, поэтому на следующем цикле не пересчитываем его заново.
    return remote.b ? { ...entry, b: remote.b } : entry;
  }

  /** Спрашивает сервер пачками: /have принимает не больше 5000 хэшей. */
  private async missingBlobs(api: Api, vaultId: string, hashes: string[]): Promise<Set<string>> {
    const missing = new Set<string>();
    const chunk = 4000;
    for (let start = 0; start < hashes.length; start += chunk) {
      const part = hashes.slice(start, start + chunk);
      for (const hash of await api.missing(vaultId, part)) missing.add(hash);
    }
    return missing;
  }

  /**
   * Скачивает блоб по адресу из записи манифеста и расшифровывает его.
   * AAD привязан к хэшу открытого текста, поэтому проверка целостности
   * работает и при адресации по шифртексту.
   */
  private async fetchPlain(api: Api, entry: FileEntry, key: Uint8Array): Promise<Uint8Array> {
    const blobHash = entry.b ?? entry.h;
    const encrypted = await api.getBlob(this.plugin.settings.vaultId, blobHash);
    let plain: Uint8Array;
    try {
      plain = decryptBlob(key, this.plugin.settings.vaultId, entry.h, encrypted);
    } catch (error) {
      // Не прошёл тег Poly1305: ключ от другого хранилища или данные чужие.
      // «invalid tag» пользователю ничего не говорит, поэтому переводим.
      console.error("Quick Sync: блоб не расшифровался", blobHash, error);
      throw new Error(t("sync.badKey"));
    }
    if (sha256Hex(plain) !== entry.h) {
      throw new Error(t("sync.badBlob"));
    }
    return plain;
  }

  /** То же, но отсутствие блоба не считается ошибкой (для предка). */
  private async tryFetchPlain(api: Api, entry: FileEntry, key: Uint8Array): Promise<Uint8Array | null> {
    try {
      return await this.fetchPlain(api, entry, key);
    } catch {
      return null;
    }
  }

  private async loadManifest(hash: string, key: Uint8Array): Promise<Manifest> {
    const encrypted = await this.plugin.api().getBlob(this.plugin.settings.vaultId, hash);
    let json: Uint8Array;
    try {
      json = decryptManifest(key, this.plugin.settings.vaultId, encrypted);
    } catch (error) {
      console.error("Quick Sync: манифест не расшифровался", hash, error);
      throw new Error(t("sync.badKey"));
    }
    const parsed = JSON.parse(decode(json)) as Manifest;
    if (!parsed || parsed.v !== 1 || typeof parsed.files !== "object") {
      throw new Error(t("sync.badManifest"));
    }
    return parsed;
  }

  private async conflictPath(path: string): Promise<string> {
    const slash = path.lastIndexOf("/");
    const dot = path.lastIndexOf(".");
    const stem = dot > slash ? path.slice(0, dot) : path;
    const ext = dot > slash ? path.slice(dot) : "";
    const device = sanitizeName(this.plugin.settings.deviceName);
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate(),
    ).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}-${String(
      now.getMinutes(),
    ).padStart(2, "0")}`;

    let candidate = `${stem} (${t("sync.conflictLabel")} · ${device} · ${stamp})${ext}`;
    let counter = 2;
    while (await this.adapter().exists(candidate)) {
      candidate = `${stem} (${t("sync.conflictLabel")} · ${device} · ${stamp} ${counter})${ext}`;
      counter++;
    }
    return candidate;
  }
}
