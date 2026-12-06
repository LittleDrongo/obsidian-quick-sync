/** Запись файла в манифесте: хэш открытого текста, размер, mtime. */
export interface FileEntry {
  /** SHA-256 открытого содержимого, hex. */
  h: string;
  /** Размер в байтах. */
  s: number;
  /** mtime файла, мс. */
  m: number;
  /**
   * SHA-256 шифртекста — адрес блоба на сервере. В манифестах до 0.5.2 поля
   * не было, и устройства качали по h, получая 404.
   */
  b?: string;
}

/** Манифест — полный снимок vault. Отсутствие пути означает удаление. */
export interface Manifest {
  v: 1;
  files: Record<string, FileEntry>;
}

/** Ответ GET /head. */
export interface HeadResponse {
  commit: string;
  manifest: string;
  parents: string[];
  created_at?: string;
}

/** Коммит в журнале. */
export interface CommitDTO {
  id: string;
  vault_id: string;
  parents: string[];
  manifest: string;
  stats: {
    files?: number;
    added?: number;
    modified?: number;
    deleted?: number;
    conflicts?: number;
    bytes?: number;
  };
  bytes_added: number;
  device: string;
  created_at: string;
}

/** Публичная информация о хранилище по приглашению. */
export interface PublicVault {
  vault_id: string;
  name: string;
  has_key: boolean;
  /**
   * У хранилища уже есть ключ (конверт, история или подключённое устройство).
   * Ссылка без ключа такому хранилищу не подойдёт. Старые серверы поле не шлют.
   */
  requires_key?: boolean;
  kdf: string;
  expires_at: string;
}

/** Ответ спаривания. */
export interface PairResponse {
  device_id: string;
  device_token: string;
  vault_id: string;
  vault_name: string;
  kdf: string;
  key_envelope: string;
}

/** Папка исключений и период хранятся в настройках плагина. */
import { t } from "./i18n";

/** Единица периода автосинхронизации. */
export type IntervalUnit = "seconds" | "minutes" | "hours";

/** Настройки плагина (data.json). */
export interface QuickSyncSettings {
  serverUrl: string;
  vaultId: string;
  vaultName: string;
  deviceId: string;
  deviceToken: string;
  deviceName: string;
  /** Мастер-ключ хранилища, base64. */
  masterKey: string;
  /** Последний синхронизированный коммит. */
  baseCommit: string;
  /** Манифест этого коммита (расшифрованный кэш). */
  baseManifest: Manifest | null;
  /** Кэш хэшей: путь → размер/mtime/хэш. */
  cache: Record<string, { h: string; s: number; m: number; b?: string }>;
  syncOnStart: boolean;
  autoPoll: boolean;
  /** Язык интерфейса: auto | ru | en | zh. */
  language: string;
  /** Период автосинхронизации: 0 — выключено. */
  intervalValue: number;
  intervalUnit: IntervalUnit;
  /** Пути-исключения, по одному на строку. */
  excludes: string;
  lastSync: number;
  lastError: string;
}

export const DEFAULT_SETTINGS: QuickSyncSettings = {
  serverUrl: "",
  vaultId: "",
  vaultName: "",
  deviceId: "",
  deviceToken: "",
  deviceName: "",
  masterKey: "",
  baseCommit: "",
  baseManifest: null,
  cache: {},
  syncOnStart: true,
  autoPoll: true,
  language: "auto",
  intervalValue: 0,
  intervalUnit: "minutes",
  excludes: "",
  lastSync: 0,
  lastError: "",
};

/** Отчёт об одном цикле синхронизации. */
export interface SyncReport {
  changed: boolean;
  files: number;
  added: number;
  modified: number;
  deleted: number;
  conflicts: number;
  bytes: number;
  commitId: string;
  /** Сколько файлов не скачалось из-за потерянного блоба. */
  warnings: number;
}

/** Параметры KDF, лежащие на сервере рядом с конвертом. */
export interface KdfParams {
  alg: "argon2id";
  salt: string;
  m: number;
  t: number;
  p: number;
  v: 1;
}

/** Конверт ключа: nonce + шифртекст. */
export interface Envelope {
  v: 1;
  nonce: string;
  ct: string;
}

/** Период автосинхронизации в миллисекундах; 0 — выключено. Не чаще 10 секунд. */
export function intervalMs(settings: QuickSyncSettings): number {
  const value = settings.intervalValue;
  if (!Number.isFinite(value) || value <= 0) return 0;
  const factor =
    settings.intervalUnit === "seconds" ? 1000 : settings.intervalUnit === "hours" ? 3_600_000 : 60_000;
  return Math.max(10_000, Math.round(value * factor));
}

/** Человеческое описание периода. */
export function intervalLabel(settings: QuickSyncSettings): string {
  if (intervalMs(settings) === 0) return t("interval.off");
  const unit =
    settings.intervalUnit === "seconds"
      ? t("unit.shortSeconds")
      : settings.intervalUnit === "hours"
        ? t("unit.shortHours")
        : t("unit.shortMinutes");
  return t("interval.every", { value: settings.intervalValue, unit });
}
