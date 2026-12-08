// Throwaway M0 spike: a local stand-in for api.anthropic.com and api.openai.com.
// No keys exist on the spike machine, so pi's built-in `anthropic` and `openai`
// providers are pointed here (see spike/capture.ts). The server:
//   - records every request body to spike/out/mock-requests.jsonl,
//   - checks tool-call / tool-result pairing the way each provider documents it
//     and answers 400 with a provider-shaped error when the pairing is broken,
//   - simulates prompt caching: cached tokens = longest common prefix (in
//     messages/input items, plus system+tools) with the previous request, chars/4,
//   - scripts the model: if the last input item is a user prompt, call `bash`
//     with the prompt's `RUN:<cmd>` (default `echo spike`); otherwise answer text.
// Usage: node spike/mock-provider.mjs [port]   (default 47811); GET /reset clears the cache simulation.
import { appendFileSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "out");
mkdirSync(OUT, { recursive: true });
const port = Number(process.argv[2] ?? 47811);
const prev = { anthropic: null, openai: null };
let seq = 0;

const json = (v) => JSON.stringify(v);
// Prefix comparison ignores Anthropic `cache_control` markers: they mark
// breakpoints and move each turn; they are not part of the cached content.
const norm = (v) => JSON.stringify(v, (k, x) => (k === "cache_control" ? undefined : x));
const chars = (v) => json(v).length;

function commonPrefixTokens(kind, body) {
	const items = kind === "anthropic" ? body.messages : body.input;
	const head = kind === "anthropic" ? [body.system, body.tools] : [body.instructions, body.tools];
	const p = prev[kind];
	prev[kind] = { head: norm(head), items: items.map(norm) };
	if (!p || p.head !== norm(head)) return { cachedItems: 0, cachedTokens: 0, totalTokens: Math.ceil(chars(body) / 4) };
	let n = 0;
	while (n < p.items.length && n < items.length && p.items[n] === norm(items[n])) n++;
	const cachedChars = chars(head) + items.slice(0, n).reduce((s, m) => s + chars(m), 0);
	return { cachedItems: n, cachedTokens: Math.ceil(cachedChars / 4), totalTokens: Math.ceil(chars(body) / 4) };
}

// Anthropic rule: every tool_use in an assistant message needs a tool_result with
// its id in the immediately following user message, and every tool_result needs
// a tool_use in the immediately preceding assistant message.
function validateAnthropic(body) {
	// Mid-conversation `system` messages (pi 1.0.0 effort hints) are skipped for adjacency.
	const msgs = body.messages.filter((m) => m.role !== "system");
	for (let i = 0; i < msgs.length; i++) {
		const m = msgs[i];
		const blocks = Array.isArray(m.content) ? m.content : [];
		if (m.role === "assistant") {
			const ids = blocks.filter((b) => b.type === "tool_use").map((b) => b.id);
			if (!ids.length) continue;
			const next = msgs[i + 1];
			const res = new Set((Array.isArray(next?.content) ? next.content : []).filter((b) => b.type === "tool_result").map((b) => b.tool_use_id));
			const missing = ids.filter((id) => !res.has(id));
			if (missing.length)
				return `messages.${i + 1}: \`tool_use\` ids were found without \`tool_result\` blocks immediately after: ${missing.join(", ")}. Each \`tool_use\` block must have a corresponding \`tool_result\` block in the next message.`;
		}
		if (m.role === "user") {
			const results = blocks.filter((b) => b.type === "tool_result");
			if (!results.length) continue;
			const before = msgs[i - 1];
			const uses = new Set((before?.role === "assistant" && Array.isArray(before.content) ? before.content : []).filter((b) => b.type === "tool_use").map((b) => b.id));
			const orphan = results.filter((r) => !uses.has(r.tool_use_id)).map((r) => r.tool_use_id);
			if (orphan.length)
				return `messages.${i}.content: unexpected \`tool_use_id\` found in \`tool_result\` blocks: ${orphan.join(", ")}. Each \`tool_result\` block must have a corresponding \`tool_use\` block in the previous message.`;
		}
	}
	return null;
}

// OpenAI Responses rule: every function_call_output needs a function_call with the
// same call_id earlier in input; every function_call needs an output.
function validateOpenAI(body) {
	const calls = new Set();
	const outs = new Set();
	for (const it of body.input) {
		if (it.type === "function_call") calls.add(it.call_id);
		if (it.type === "function_call_output") {
			if (!calls.has(it.call_id)) return `No tool call found for function call output with call_id ${it.call_id}.`;
			outs.add(it.call_id);
		}
	}
	for (const c of calls) if (!outs.has(c)) return `No tool output found for function call ${c}.`;
	return null;
}

function lastIsUserPrompt(kind, body) {
	if (kind === "anthropic") {
		// pi 1.0.0 may append a trailing `role: "system"` effort message; skip it.
		const m = body.messages.findLast((x) => x.role !== "system");
		const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
		return m.role === "user" && !blocks.some((b) => b.type === "tool_result") ? blocks.map((b) => b.text ?? "").join("") : null;
	}
	const it = body.input.findLast((x) => x.role !== "system" && x.role !== "developer");
	if (it.role !== "user") return null;
	return typeof it.content === "string" ? it.content : it.content.map((c) => c.text ?? "").join("");
}

function sse(res, events) {
	res.writeHead(200, { "content-type": "text/event-stream", "request-id": `req_mock_${seq}` });
	for (const e of events) res.write(`event: ${e.type}\ndata: ${json(e)}\n\n`);
	res.end();
}

function anthropicStream(res, model, text, toolCmd, usage) {
	const u = { input_tokens: usage.totalTokens - usage.cachedTokens, output_tokens: 0, cache_read_input_tokens: usage.cachedTokens, cache_creation_input_tokens: 0 };
	const ev = [{ type: "message_start", message: { id: `msg_mock_${seq}`, type: "message", role: "assistant", model, content: [], stop_reason: null, usage: u } }];
	if (toolCmd) {
		ev.push({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_mock_${seq}`, name: "bash", input: {} } });
		ev.push({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: json({ command: toolCmd }) } });
	} else {
		ev.push({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
		ev.push({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
	}
	ev.push({ type: "content_block_stop", index: 0 });
	ev.push({ type: "message_delta", delta: { stop_reason: toolCmd ? "tool_use" : "end_turn" }, usage: { ...u, output_tokens: 7 } });
	ev.push({ type: "message_stop" });
	sse(res, ev);
}

function openaiStream(res, model, text, toolCmd, usage) {
	const id = `resp_mock_${seq}`;
	const item = toolCmd
		? { type: "function_call", id: `fc_mock_${seq}`, call_id: `call_mock_${seq}`, name: "bash", arguments: json({ command: toolCmd }), status: "completed" }
		: { type: "message", id: `msg_mock_${seq}`, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] };
	const ev = [{ type: "response.created", response: { id, status: "in_progress", model } }];
	ev.push({ type: "response.output_item.added", output_index: 0, item: toolCmd ? { ...item, arguments: "" } : { ...item, content: [] } });
	if (toolCmd) ev.push({ type: "response.function_call_arguments.delta", output_index: 0, item_id: item.id, delta: item.arguments });
	else ev.push({ type: "response.output_text.delta", output_index: 0, item_id: item.id, content_index: 0, delta: text });
	ev.push({ type: "response.output_item.done", output_index: 0, item });
	ev.push({
		type: "response.completed",
		response: {
			id,
			status: "completed",
			model,
			output: [item],
			usage: { input_tokens: usage.totalTokens, input_tokens_details: { cached_tokens: usage.cachedTokens }, output_tokens: 7, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: usage.totalTokens + 7 },
		},
	});
	sse(res, ev);
}

createServer((req, res) => {
	let raw = "";
	req.on("data", (c) => (raw += c));
	req.on("end", () => {
		if (req.url === "/reset") {
			prev.anthropic = prev.openai = null;
			res.writeHead(204).end();
			return;
		}
		seq++;
		const kind = req.url.includes("/messages") ? "anthropic" : req.url.includes("/responses") ? "openai" : null;
		if (!kind) {
			res.writeHead(404).end();
			return;
		}
		const body = JSON.parse(raw);
		const error = kind === "anthropic" ? validateAnthropic(body) : validateOpenAI(body);
		const usage = error ? null : commonPrefixTokens(kind, body);
		appendFileSync(join(OUT, "mock-requests.jsonl"), `${json({ seq, kind, url: req.url, error, usage, body })}\n`);
		if (error) {
			const payload =
				kind === "anthropic"
					? { type: "error", error: { type: "invalid_request_error", message: error } }
					: { error: { message: error, type: "invalid_request_error", param: "input", code: null } };
			res.writeHead(400, { "content-type": "application/json" }).end(json(payload));
			return;
		}
		const prompt = lastIsUserPrompt(kind, body);
		const run = prompt?.match(/RUN:(.+)$/m)?.[1]?.trim();
		const toolCmd = prompt !== null && !/NOTOOL/.test(prompt) ? (run ?? "echo spike") : null;
		const text = `mock reply ${seq}`;
		(kind === "anthropic" ? anthropicStream : openaiStream)(res, body.model, text, toolCmd, usage);
	});
}).listen(port, "127.0.0.1", () => console.log(`mock provider on http://127.0.0.1:${port}`));
