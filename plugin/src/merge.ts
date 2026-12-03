/**
 * Слияние текста по строкам: чистый diff3, union для вставок, конфликт.
 *
 * Правила:
 *  1. Изменения в разных местах — склеиваются молча (как git merge).
 *  2. Конфликт, где обе стороны только вставили строки (предок пуст в этом
 *     месте), — union: остаются оба блока. Это случай «Списка книг».
 *  3. Конфликт, где менялись/удалялись существующие строки, — не сливаем:
 *     вызывающий сохраняет локальную версию, а удалённую — отдельным файлом.
 */
import { diff3MergeRegions } from "node-diff3";

export interface MergeOutcome {
  /** Итоговый текст (для union и чистого мержа). */
  text: string;
  /** Есть настоящий конфликт — text неполный, использовать нельзя. */
  conflict: boolean;
  /** Был применён union. */
  union: boolean;
  /** Сколько конфликтных участков. */
  conflicts: number;
}

const BINARY_EXT = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "tif", "tiff", "avif", "heic",
  "pdf", "zip", "gz", "tar", "7z", "rar", "bz2", "xz", "zst",
  "mp3", "m4a", "ogg", "wav", "flac", "aac", "opus",
  "mp4", "mkv", "mov", "avi", "webm", "wmv",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp",
  "excalidraw", "canvas", "bin", "exe", "dll", "so", "dylib", "sqlite", "db",
  "woff", "woff2", "ttf", "otf", "eot",
]);

/** Быстрая проверка по расширению. */
export function hasBinaryExt(path: string): boolean {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return false;
  return BINARY_EXT.has(path.slice(dot + 1).toLowerCase());
}

/** Похоже ли содержимое на бинарное: NUL-байты или битый UTF-8. */
export function looksBinary(data: Uint8Array): boolean {
  const sample = data.subarray(0, Math.min(data.length, 65536));
  for (const byte of sample) {
    if (byte === 0) return true;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return true;
  }
  let bad = 0;
  for (const ch of text) if (ch === "\uFFFD") bad++;
  return bad / Math.max(text.length, 1) > 0.005;
}

function split(value: string): { lines: string[]; trailing: boolean } {
  if (value === "") return { lines: [], trailing: false };
  const trailing = value.endsWith("\n");
  const lines = value.split("\n");
  if (trailing) lines.pop();
  return { lines, trailing };
}

function join(lines: string[], trailing: boolean): string {
  if (lines.length === 0) return "";
  return lines.join("\n") + (trailing ? "\n" : "");
}

function sameBlock(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Трёхсторонний мерж строк. */
export function mergeText(base: string, ours: string, theirs: string): MergeOutcome {
  if (ours === theirs) return { text: ours, conflict: false, union: false, conflicts: 0 };
  if (base === ours) return { text: theirs, conflict: false, union: false, conflicts: 0 };
  if (base === theirs) return { text: ours, conflict: false, union: false, conflicts: 0 };

  const a = split(ours);
  const o = split(base);
  const b = split(theirs);
  const trailing = a.trailing || b.trailing;

  const regions = diff3MergeRegions(a.lines, o.lines, b.lines);
  const out: string[] = [];
  let conflict = false;
  let union = false;
  let conflicts = 0;

  for (const region of regions) {
    if (region.stable) {
      out.push(...region.bufferContent);
      continue;
    }
    if (region.oContent.length === 0) {
      union = true;
      out.push(...region.aContent);
      if (region.bContent.length > 0 && !sameBlock(region.aContent, region.bContent)) {
        out.push(...region.bContent);
      }
      continue;
    }
    conflict = true;
    conflicts++;
    // Настоящий конфликт: текст не собираем, вернём локальную версию.
    out.push(...region.aContent);
  }

  return { text: join(out, trailing), conflict, union, conflicts };
}
