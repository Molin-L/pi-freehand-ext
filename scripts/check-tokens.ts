// Token budget (D25): estimated tokens (ceil(chars / 4)) of src/prompt.md must
// stay under 600, and the prompt must have at most 250 words. F7 and F10 add
// the tool schemas to this count.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const TOKEN_LIMIT = 600;
const WORD_LIMIT = 250;
const promptPath = join(import.meta.dirname, "..", "src", "prompt.md");

const prompt = existsSync(promptPath) ? readFileSync(promptPath, "utf8") : "";
const tokens = Math.ceil(prompt.length / 4);
const words = prompt.split(/\s+/).filter((w) => w !== "").length;

console.log(`src/prompt.md: ${tokens} estimated tokens (limit < ${TOKEN_LIMIT}), ${words} words (limit <= ${WORD_LIMIT})`);
console.log(`total: ${tokens} estimated tokens`);

let failed = false;
if (tokens >= TOKEN_LIMIT) {
  console.error(`FAIL: ${tokens} estimated tokens, limit is < ${TOKEN_LIMIT}`);
  failed = true;
}
if (words > WORD_LIMIT) {
  console.error(`FAIL: prompt has ${words} words, limit is ${WORD_LIMIT}`);
  failed = true;
}
process.exit(failed ? 1 : 0);
