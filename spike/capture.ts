// Throwaway M0 spike helper shared by the spike extensions.
// - Appends every provider payload (before_provider_request) to spike/out/<name>.jsonl.
// - When SPIKE_MOCK_URL is set, points pi's built-in `anthropic` and `openai`
//   providers at the local mock (spike/mock-provider.mjs); baseUrl only, so the
//   built-in models and request builders stay exactly as shipped.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const OUT = join(dirname(fileURLToPath(import.meta.url)), "out");

export function log(name: string, record: unknown): void {
	mkdirSync(OUT, { recursive: true });
	appendFileSync(join(OUT, `${name}.jsonl`), `${JSON.stringify(record)}\n`);
}

export function capture(pi: ExtensionAPI, name: string): void {
	const mock = process.env.SPIKE_MOCK_URL;
	if (mock) {
		pi.registerProvider("anthropic", { baseUrl: mock });
		pi.registerProvider("openai", { baseUrl: `${mock}/v1` });
	}
	let n = 0;
	pi.on("before_provider_request", (event) => {
		log(name, { kind: "payload", n: n++, ts: Date.now(), payload: event.payload });
		return undefined;
	});
}
