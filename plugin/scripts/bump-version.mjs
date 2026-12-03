/** Поднимает версию в manifest.json и package.json сразу в двух местах. */
import fs from "node:fs";

const version = process.argv[2];
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("usage: node scripts/bump-version.mjs 0.4.0");
  process.exit(1);
}

for (const file of ["manifest.json", "package.json"]) {
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  data.version = version;
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
}
console.log(`version ${version}`);
