import esbuild from "esbuild";
import fs from "node:fs";
import process from "process";
import builtins from "builtin-modules";

const banner = `/*
Quick Sync — плагин синхронизации Obsidian.
Собрано esbuild. Правки вносите в src/, а не сюда.
*/`;

const production = process.argv[2] === "production";

// Источник истины — manifest.json в корне репозитория: его читает каталог
// Obsidian. Для локальной установки плагину нужна копия рядом с main.js,
// поэтому сборка кладёт её сюда сама.
fs.copyFileSync("../manifest.json", "manifest.json");

const context = await esbuild.context({
  banner: { js: banner },
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
    ...builtins,
  ],
  format: "cjs",
  target: "es2018",
  // Кириллица в бандле остаётся читаемой: проще искать строки и смотреть диффы.
  charset: "utf8",
  logLevel: "info",
  sourcemap: production ? false : "inline",
  treeShaking: true,
  minify: production,
  outfile: "main.js",
});

if (production) {
  await context.rebuild();
  await context.dispose();
  process.exit(0);
} else {
  await context.watch();
}
