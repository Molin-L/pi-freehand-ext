// Test extension (D32): registers provider `fake` pointing at the fake server
// and appends every `before_provider_request` payload as one JSON line to
// $FREEHAND_CAPTURE.
import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function fakeProvider(pi: ExtensionAPI): void {
  const baseUrl = process.env.FREEHAND_FAKE_URL;
  const api = process.env.FREEHAND_FAKE_API ?? "anthropic-messages";
  const capture = process.env.FREEHAND_CAPTURE;
  if (!baseUrl || !capture) throw new Error("fake-provider needs FREEHAND_FAKE_URL and FREEHAND_CAPTURE");
  if (api !== "anthropic-messages" && api !== "openai-completions") throw new Error(`unsupported FREEHAND_FAKE_API: ${api}`);

  pi.registerProvider("fake", {
    baseUrl: api === "openai-completions" ? `${baseUrl}/v1` : baseUrl,
    apiKey: "test",
    api,
    models: [
      {
        id: "fake-model",
        name: "Fake Model",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 200000,
        maxTokens: 8192,
      },
    ],
  });

  pi.on("before_provider_request", (event) => {
    appendFileSync(capture, JSON.stringify(event.payload) + "\n");
    return undefined;
  });
}
