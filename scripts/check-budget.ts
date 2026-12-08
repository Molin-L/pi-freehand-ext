// Line budget (D3, D33): non-blank lines of src/**/*.ts must stay under 600,
// and package.json must not declare runtime dependencies.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const LIMIT = 600;
const root = join(import.meta.dirname, "..");

function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsFiles(path));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(path);
  }
  return out.sort();
}

let total = 0;
for (const file of tsFiles(join(root, "src"))) {
  const lines = readFileSync(file, "utf8").split("\n").filter((l) => l.trim() !== "").length;
  total += lines;
  console.log(`${String(lines).padStart(5)}  ${relative(root, file)}`);
}
console.log(`${String(total).padStart(5)}  total (limit < ${LIMIT})`);

let failed = false;
if (total >= LIMIT) {
  console.error(`FAIL: src has ${total} non-blank lines, limit is < ${LIMIT}`);
  failed = true;
}
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { dependencies?: Record<string, string> };
const deps = Object.keys(pkg.dependencies ?? {});
if (deps.length > 0) {
  console.error(`FAIL: package.json has runtime dependencies: ${deps.join(", ")}`);
  failed = true;
}
process.exit(failed ? 1 : 0);
