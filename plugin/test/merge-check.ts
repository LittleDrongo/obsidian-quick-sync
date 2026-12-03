/**
 * Проверка mergeText без Obsidian: npx esbuild → node.
 * Запуск: npm run test:merge (см. package.json).
 */
import { mergeText, looksBinary, hasBinaryExt } from "../src/merge";

let failed = 0;

function check(name: string, condition: boolean, details?: unknown): void {
  if (condition) {
    console.log("ok   " + name);
    return;
  }
  failed++;
  console.error("FAIL " + name, details ?? "");
}

// 1. Разные места файла — чистый мерж.
{
  const base = "A\nB\nC\nD\nE";
  const ours = "A\nB\nC\nD\nE\nX";
  const theirs = "A\nB1\nC\nD\nE";
  const result = mergeText(base, ours, theirs);
  check("разные места: без конфликта", !result.conflict);
  check("разные места: обе правки", result.text === "A\nB1\nC\nD\nE\nX", result.text);
}

// 2. «Список книг»: обе стороны дописали в конец.
{
  const base = "1. Дюна\n2. Солярис";
  const ours = base + "\n3. Пикник на обочине";
  const theirs = base + "\n3. Мастер и Маргарита";
  const result = mergeText(base, ours, theirs);
  check("список: без конфликта", !result.conflict);
  check("список: union", result.union);
  check("список: обе книги", result.text.includes("Пикник") && result.text.includes("Мастер"));
}

// 3. Одинаковая вставка с двух сторон не дублируется.
{
  const base = "a\nb";
  const both = base + "\nc";
  const result = mergeText(base, both, both);
  check("одинаковая вставка: без дубля", result.text === both, result.text);
}

// 4. Правка одной и той же строки — настоящий конфликт.
{
  const base = "a\nb\nc";
  const ours = "a\nB1\nc";
  const theirs = "a\nB2\nc";
  const result = mergeText(base, ours, theirs);
  check("одинаковая строка: конфликт", result.conflict);
}

// 5. Удаление с одной стороны и правка с другой в разных местах.
{
  const base = "A\nB\nC\nD";
  const ours = "A\nC\nD"; // удалили B
  const theirs = "A\nB\nC\nD2"; // поправили D
  const result = mergeText(base, ours, theirs);
  check("удаление + правка: без конфликта", !result.conflict, result);
  check("удаление + правка: результат", result.text === "A\nC\nD2", result.text);
}

// 6. Пустой предок и разные вставки — union.
{
  const result = mergeText("", "первая", "вторая");
  check("пустой предок: union", result.union && !result.conflict);
  check("пустой предок: обе строки", result.text.includes("первая") && result.text.includes("вторая"));
}

// 7. Бинарники.
{
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
  check("png по расширению", hasBinaryExt("attachments/photo.png"));
  check("png по содержимому", looksBinary(png));
  check("текст не бинарный", !looksBinary(new TextEncoder().encode("привет\nмир")));
}

if (failed > 0) {
  console.error(`\n${failed} проверок провалено`);
  process.exit(1);
}
console.log("\nвсе проверки пройдены");
