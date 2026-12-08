// Scripted fake model server (D32). Each provider request consumes the next
// turn of the script and gets it back as an Anthropic Messages SSE stream or an
// OpenAI Chat Completions stream.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type ToolCall = { name: string; input: Record<string, unknown> };
export type Turn = { text?: string; toolCalls?: ToolCall[] };
export type FakeApi = "anthropic-messages" | "openai-completions";

export type FakeServer = {
  url: string;
  /** Raw request bodies in arrival order. */
  requests: unknown[];
  close(): Promise<void>;
};

function sse(res: ServerResponse, event: string | null, data: unknown): void {
  if (event !== null) res.write(`event: ${event}\n`);
  res.write(`data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
}

function writeAnthropic(res: ServerResponse, turn: Turn, n: number): void {
  const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  sse(res, "message_start", {
    type: "message_start",
    message: { id: `msg_${n}`, type: "message", role: "assistant", model: "fake-model", content: [], stop_reason: null, stop_sequence: null, usage },
  });
  let index = 0;
  if (turn.text !== undefined) {
    sse(res, "content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } });
    sse(res, "content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: turn.text } });
    sse(res, "content_block_stop", { type: "content_block_stop", index });
    index++;
  }
  for (const [i, call] of (turn.toolCalls ?? []).entries()) {
    const id = `toolu_${n}_${i}`;
    sse(res, "content_block_start", { type: "content_block_start", index, content_block: { type: "tool_use", id, name: call.name, input: {} } });
    sse(res, "content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } });
    sse(res, "content_block_stop", { type: "content_block_stop", index });
    index++;
  }
  const stop = turn.toolCalls?.length ? "tool_use" : "end_turn";
  sse(res, "message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } });
  sse(res, "message_stop", { type: "message_stop" });
}

function writeOpenAI(res: ServerResponse, turn: Turn, n: number): void {
  const base = { id: `chatcmpl_${n}`, object: "chat.completion.chunk", created: 0, model: "fake-model" };
  const chunk = (delta: unknown, finish: string | null) => sse(res, null, { ...base, choices: [{ index: 0, delta, finish_reason: finish }] });
  chunk({ role: "assistant", content: "" }, null);
  if (turn.text !== undefined) chunk({ content: turn.text }, null);
  for (const [i, call] of (turn.toolCalls ?? []).entries()) {
    chunk({ tool_calls: [{ index: i, id: `call_${n}_${i}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) } }] }, null);
  }
  chunk({}, turn.toolCalls?.length ? "tool_calls" : "stop");
  sse(res, null, { ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
  sse(res, null, "[DONE]");
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function startFakeServer(script: Turn[], api: FakeApi): Promise<FakeServer> {
  const requests: unknown[] = [];
  const server: Server = createServer((req, res) => {
    void readBody(req).then((body) => {
      if (req.method !== "POST") {
        res.writeHead(404).end();
        return;
      }
      const n = requests.length;
      requests.push(body === "" ? null : JSON.parse(body));
      const turn = script[n];
      if (turn === undefined) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { type: "fake_server", message: `script has no turn ${n}` } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      if (api === "anthropic-messages") writeAnthropic(res, turn, n);
      else writeOpenAI(res, turn, n);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
