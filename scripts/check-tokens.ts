// Token budget (D25): estimated tokens (ceil(chars / 4)) of src/prompt.md must
// stay under 600, and the prompt must have at most 250 words. The bash schema
// and the context_edit schema and description count toward the same limit.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BASH_DESCRIPTION, BASH_PARAMS } from "../src/bash.ts";
import { EDIT_DESCRIPTION, EDIT_PARAMS } from "../src/edits.ts";

const TOKEN_LIMIT = 600;
const WORD_LIMIT = 250;
const promptPath = join(import.meta.dirname, "..", "src", "prompt.md");

const prompt = existsSync(promptPath) ? readFileSync(promptPath, "utf8") : "";
const tokens = Math.ceil(prompt.length / 4);
const words = prompt.split(/\s+/).filter((w) => w !== "").length;
const bashTokens = Math.ceil((JSON.stringify(BASH_PARAMS).length + BASH_DESCRIPTION.length) / 4);
const editTokens = Math.ceil((JSON.stringify(EDIT_PARAMS).length + EDIT_DESCRIPTION.length) / 4);
const total = tokens + bashTokens + editTokens;

console.log(`src/prompt.md: ${tokens} estimated tokens, ${words} words (limit <= ${WORD_LIMIT})`);
console.log(`bash schema + description: ${bashTokens} estimated tokens`);
console.log(`context_edit schema + description: ${editTokens} estimated tokens`);
console.log(`total: ${total} estimated tokens (limit < ${TOKEN_LIMIT})`);

let failed = false;
if (total >= TOKEN_LIMIT) {
  console.error(`FAIL: ${total} estimated tokens, limit is < ${TOKEN_LIMIT}`);
  failed = true;
}
if (words > WORD_LIMIT) {
  console.error(`FAIL: prompt has ${words} words, limit is ${WORD_LIMIT}`);
  failed = true;
}
process.exit(failed ? 1 : 0);
