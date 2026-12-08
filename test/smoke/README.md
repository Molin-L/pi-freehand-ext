# Smoke tests

These tests drive the real pi CLI (`@earendil-works/pi-coding-agent`, pinned
to 1.0.0 in devDependencies) in `--print` mode against a scripted fake model.

- `fake-server.ts` is a local `node:http` server. Each provider request gets
  the next turn of a script (text and/or tool calls), streamed as Anthropic
  Messages SSE or OpenAI Chat Completions chunks.
- `fake-provider.ts` is a test extension. It registers provider `fake`
  (`FREEHAND_FAKE_URL`, `FREEHAND_FAKE_API`) through the real API route
  (`pi.registerProvider` with `api: "anthropic-messages"` or
  `"openai-completions"`), and appends each `before_provider_request` payload
  as one JSON line to `$FREEHAND_CAPTURE`. The `streamSimple` fallback was not
  needed.
- `harness.ts` exports `runPi()`. Each run gets fresh temp dirs for
  `PI_CODING_AGENT_DIR`, `PI_CODING_AGENT_SESSION_DIR` and the working dir,
  sets `PI_OFFLINE=1`, and can write a `freehand` object into the global (`<agentDir>/settings.json`)
  and the project (`<cwd>/.pi/settings.json`) pi settings. pi reads project
  settings only for a trusted project, so tests that use them pass `--approve`.

Run with `npm run test:smoke`.

## Normalized fields in the isolation test

Two runs of the same script without the extension differ in one place only:
the working directory that pi writes into the system prompt
(`<cwd>…</cwd>` in Anthropic `system[].text`, and in the OpenAI
`messages[0].content` system message). Each run uses its own temp dir, so
`isolation.test.ts` replaces that path with `<cwd>` before it compares the
payload JSON strings. Nothing else is normalized.
