/** Поднимает версию в корневом manifest.json и package.json плагина. */
import fs from "node:fs";

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("usage: node scripts/bump-version.mjs 0.4.0 (из каталога plugin)");
  process.exit(1);
}

const manifestPath = "../manifest.json";
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.version = version;
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

// Копия для локальной установки: та же, что сделает сборка.
fs.copyFileSync(manifestPath, "manifest.json");

const pkgPath = "package.json";
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
pkg.version = version;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n", "utf8");

console.log(`version ${version}`);
