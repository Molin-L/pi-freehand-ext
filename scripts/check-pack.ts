// Pack content check (D25, D29): the published tarball holds exactly
// package.json, README.md, LICENSE and the files under src/.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";

const root = join(import.meta.dirname, "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(path));
    else if (entry.isFile()) out.push(relative(root, path).split("\\").join("/"));
  }
  return out;
}

const expected = new Set(["package.json", "README.md", "LICENSE", ...walk(join(root, "src"))]);
const json = execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: root, encoding: "utf8" });
const [result] = JSON.parse(json) as Array<{ files: Array<{ path: string }> }>;
const actual = new Set(result.files.map((f) => f.path));

for (const path of [...actual].sort()) console.log(`  ${path}`);
const extra = [...actual].filter((p) => !expected.has(p)).sort();
const missing = [...expected].filter((p) => !actual.has(p)).sort();
for (const p of extra) console.error(`FAIL: unexpected file in package: ${p}`);
for (const p of missing) console.error(`FAIL: missing file in package: ${p}`);
console.log(`${actual.size} files packed`);
process.exit(extra.length + missing.length > 0 ? 1 : 0);
