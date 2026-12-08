// Throwaway M0 spike helper shared by the spike extensions.
// - Appends every provider payload (before_provider_request) to spike/out/<name>.jsonl.
// - When SPIKE_MOCK_URL is set, points pi's built-in `anthropic` and `openai`
//   providers at the local mock (spike/mock-provider.mjs); baseUrl only, so the
//   built-in models and request builders stay exactly as shipped.
// - Live mode (SPIKE_MOCK_URL empty): if OPENAI_BASE_URL is set, points the
//   built-in `openai` provider at it (baseUrl only). The base URL and the key are
//   never logged. Request headers are not captured at all.
// - Logs each provider response status and each assistant message's usage,
//   stop reason and error, so live runs record acceptance and cached tokens.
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
	} else if (process.env.OPENAI_BASE_URL) {
		pi.registerProvider("openai", { baseUrl: process.env.OPENAI_BASE_URL });
	}
	let n = 0;
	pi.on("before_provider_request", (event) => {
		log(name, { kind: "payload", n: n++, ts: Date.now(), payload: event.payload });
		return undefined;
	});
	pi.on("after_provider_response", (event) => {
		log(name, { kind: "response", n: n - 1, status: event.status });
		return undefined;
	});
	pi.on("message_end", (event) => {
		const m = event.message as { role?: string; usage?: unknown; stopReason?: string; errorMessage?: string; responseId?: string };
		if (m.role !== "assistant") return undefined;
		log(name, { kind: "assistant", n: n - 1, stopReason: m.stopReason, errorMessage: m.errorMessage ?? null, usage: m.usage, responseId: m.responseId });
		return undefined;
	});
}
