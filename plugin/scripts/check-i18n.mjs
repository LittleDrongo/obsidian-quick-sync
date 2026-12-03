/**
 * Проверка словарей: все используемые ключи есть, и каждый переведён на три языка.
 * Запуск: node scripts/check-i18n.mjs (из каталога plugin).
 */
import fs from "node:fs";

const dir = "src";
const files = fs.readdirSync(dir).filter((name) => name.endsWith(".ts"));
const used = new Set();

for (const file of files) {
  if (file === "i18n.ts") continue;
  const text = fs.readFileSync(`${dir}/${file}`, "utf8");
  for (const match of text.matchAll(/\bt\("([^"]+)"/g)) used.add(match[1]);
}

const source = fs.readFileSync(`${dir}/i18n.ts`, "utf8");
const counts = new Map();
for (const match of source.matchAll(/^\s{2}"([a-zA-Z0-9_.]+)":/gm)) {
  counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
}

const missing = [...used].filter((key) => !counts.has(key)).sort();
const uneven = [...counts].filter(([, count]) => count !== 3).map(([key, count]) => `${key}×${count}`);
const unused = [...counts.keys()].filter((key) => !used.has(key)).sort();

console.log(`ключей используется: ${used.size}, в словаре: ${counts.size}`);
if (missing.length) console.log(`НЕТ В СЛОВАРЕ: ${missing.join(", ")}`);
if (uneven.length) console.log(`НЕ НА ТРЁХ ЯЗЫКАХ: ${uneven.join(", ")}`);
if (unused.length) console.log(`НЕ ИСПОЛЬЗУЮТСЯ: ${unused.join(", ")}`);

process.exit(missing.length || uneven.length ? 1 : 0);
