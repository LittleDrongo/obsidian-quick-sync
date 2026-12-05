/**
 * Заглушка obsidian для проверок в node: движку синхронизации нужны лишь
 * нормализация путей и языковые функции. Сети здесь нет по замыслу.
 */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

export function getLanguage(): string {
  return "ru";
}

export function requireApiVersion(): boolean {
  return true;
}

export function requestUrl(): never {
  throw new Error("тест: сеть запрещена, используйте поддельный Api");
}
