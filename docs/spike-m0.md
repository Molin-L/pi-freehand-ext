# M0 spike: evidence

Dec 8, 2026. This file records how the M0 spike answered the open questions in [PRD.md](PRD.md#open-questions). For each question it gives the commands, the provider and model, and payload excerpts. The spike code is in `spike/` and is throwaway.

## Setup

- **pi version.** pi 1.0.0, run from `~/.pi/agent/install/releases/1.0.0/node_modules/.bin/pi`. The machine default `pi` is 1.8.0 and was not used. `spike/pi.sh` wraps the call. It sets an isolated agent dir (`PI_CODING_AGENT_DIR=spike/out/agent*`) and passes `--offline --no-extensions --no-skills --no-prompt-templates --no-context-files`, so `~/.pi/agent` was neither read nor changed.
- **Payload capture.** `spike/capture.ts` writes each `before_provider_request` payload to `spike/out/<name>.jsonl`. `spike/out/` is gitignored.
- **Providers: a local mock, not live.** This machine has no provider credentials. `pi auth check --provider anthropic|openai|openai-codex --no-refresh` prints `not_ready` for all three, `auth.json` is `{}`, and no API key environment variables are set. The coordinator did not answer the gap, so the worker chose this: `capture.ts` registers `pi.registerProvider("anthropic", {baseUrl})` and `pi.registerProvider("openai", {baseUrl})` with only the base URL, pointing at `spike/mock-provider.mjs` (127.0.0.1:47811). pi's built-in models and request builders stay unchanged, so the captured payloads are exactly what pi 1.0.0 would send to the real APIs.
  - Models: `anthropic/claude-opus-5-5` (api `anthropic-messages`) and `openai/gpt-6.1-sol` (api `openai-responses`).
  - The mock checks tool-call pairing by each provider's documented rule. A broken pair gets a 400 shaped like the provider's error. Anthropic's rule: each `tool_use` needs a `tool_result` in the next message, and each `tool_result` needs a `tool_use` in the previous message. OpenAI's rule: each `function_call_output` needs an earlier `function_call` with the same `call_id`, and each call needs an output.
  - The mock simulates the prompt cache. It counts how many leading messages or input items equal the previous request's (system and tools included). Anthropic `cache_control` markers are ignored in that comparison because they move each turn.
- **Live checks.** Questions (a) and (b) were later run live on the OpenAI Responses API through a third-party OpenAI-compatible gateway, with model `gpt-5.6-luna`. See [Live run: OpenAI-compatible gateway](#live-run-openai-compatible-gateway-gpt-56-luna). **Anthropic is not verified live**: the gateway serves no Anthropic models, and no Anthropic key is available. To repeat a run against a real API, export the key (and `OPENAI_BASE_URL` for a gateway), then run with `SPIKE_MOCK_URL=` (empty).

Start the mock before any run: `node spike/mock-provider.mjs`. `python3 spike/show.py` prints a per-request digest of `spike/out/mock-requests.jsonl`. The `#n` numbers below are the mock's request sequence numbers in each run.

## (a) Meter as a `custom_message` entry

`spike/meter.ts` returns `{entries: [{type: "custom_message", customType: "freehand-meter", display: true, content: "[meter n] ..."}]}` from `turn_end` when `toolResults.length > 0`.

Command: `spike/run-meter.sh`. For each model it runs two prompts in one session (`pi -p "turn A RUN:echo one"`, then `pi -p -c "turn B RUN:echo two"`), and each prompt makes one bash call.

**Where the meter lands.** pi turns the entry into a user message right after the tool result.

Anthropic, request #2:
```json
{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_mock_1","content":"one\n","is_error":false}]},
{"role":"user","content":[{"type":"text","text":"[meter 1] ctx 1234/200000 tok, cached 90%, $0.01, 3s, turn 0, jobs 0","cache_control":{"type":"ephemeral"}}]},
{"role":"system","content":[],"output_config":{"effort":"medium"}}
```
The last item is pi 1.0.0's own effort message. pi sends it on every Anthropic request, with or without the extension.

OpenAI, request #6:
```json
{"type":"function_call_output","call_id":"call_mock_5","output":"one\n"},
{"role":"user","content":[{"type":"input_text","text":"[meter 1] ctx 1234/200000 tok, cached 90%, $0.01, 3s, turn 0, jobs 0"}]}
```

**Accepted?** Yes by the mock: all 8 requests passed pairing validation. Live on the OpenAI-compatible gateway, all 4 requests returned 200 (see the live section). On Anthropic the meter is a second consecutive user message. The Messages API documents that it combines consecutive same-role turns, but this was not checked live.

**Cache prefix.** Every request reuses all items of the one before it, so the meter never moves the prefix:

| Request | Provider | Items in request | Items equal to the previous request |
| --- | --- | --- | --- |
| #2 | anthropic | 6 | 2 (all of #1) |
| #3 | anthropic | 9 | 6 (all of #2) |
| #4 | anthropic | 13 | 9 (all of #3) |
| #6 | openai | 5 | 2 (all of #5) |
| #7 | openai | 7 | 5 (all of #6) |
| #8 | openai | 10 | 7 (all of #7) |

**Result.** No rejection and no prefix move, so the D18 fallback (append the meter to the last tool result) is not triggered. The live OpenAI-compatible run agrees (see the live section). Anthropic is still not checked live.

## (b) Replacement on an assistant entry with tool calls; exact restore

`spike/omit-restore.ts` writes one edit set, chosen by `SPIKE_STEP`, at the first `turn_end` of each pi process. The target is always A1, the first assistant entry with tool calls, and R1, its tool-result entry. Restore reads the raw content from `ProjectedSessionEntry.sourceEntry.message.content` and writes `{content: <raw>}` (D14).

Command: `spike/run-omit-restore.sh`. Each model gets one session and these steps in order: `none, replace-assistant, restore-assistant, omit-result, restore-result, stub-result, restore-result, omit-pair, restore-pair`. Each step is one `pi -p [-c] "step <s> RUN:echo <s>"`. Then `python3 spike/restore_check.py` runs.

Edits written (Anthropic session; A1=`678edc70`, R1=`d1f0d2e0`):
```json
{"type":"context_edit","targetId":"678edc70","replacement":{"content":"[spike: assistant entry replaced]"}}
{"type":"context_edit","targetId":"678edc70","replacement":{"content":[{"type":"toolCall","id":"toolu_mock_11","name":"bash","arguments":{"command":"echo none"}}]}}
{"type":"context_edit","targetId":"d1f0d2e0","replacement":null}
{"type":"context_edit","targetId":"d1f0d2e0","replacement":{"content":"[omitted d1f0d2e0: bash result, 2 tokens; context_edit restore d1f0d2e0 brings it back]"}}
{"type":"context_edit","targetId":"d1f0d2e0","replacement":{"content":[{"type":"text","text":"none\n"}]}}
```
On OpenAI the raw tool-call id is `call_mock_28|fc_mock_28` (call_id|item id), and it round-trips through restore unchanged.

**String replacement on an assistant entry with tool calls breaks the structure.** pi normalizes the string into one text block, so the `tool_use` / `function_call` is gone and the result is left orphaned.

Anthropic #14 → 400:
```json
{"role":"assistant","content":[{"type":"text","text":"[spike: assistant entry replaced]"}]},
{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_mock_11","content":"none\n","is_error":false}]}
```
Error: `messages.2.content: unexpected tool_use_id found in tool_result blocks: toolu_mock_11`.

OpenAI #31 → 400: the item becomes `{"type":"message","role":"assistant","content":[{"type":"output_text","text":"[spike: assistant entry replaced]"}],"id":"msg_pi_1"}`. The error is `No tool call found for function call output with call_id call_mock_28`.

pi does **not** repair this case. Every later request fails until a restore is written. `turn_end` still fires on the failed turn with `outcome: "error"`, and edits returned there are applied. That is how the `restore-assistant` step recovered the session.

**`null` on a tool result stays valid.** pi inserts a placeholder result itself. Anthropic #17: `{"type":"tool_result","tool_use_id":"toolu_mock_11","content":"No result provided","is_error":true}`. OpenAI #34: `{"type":"function_call_output","call_id":"call_mock_28","output":"No result provided"}`. The D20 stub form (#21, #38) is also valid, and it tells the model what was removed and how to get it back.

**`null` on A1 and R1 in one batch** (omit-pair, Anthropic #25 and OpenAI #42) removes both, and the requests stay valid.

**Exact restore.** This is the output of `restore_check.py`. The baseline is the last pre-edit request: Anthropic #13, OpenAI #30. `True` means the item's JSON bytes equal the baseline.

| Step | Anthropic | A1 | R1 | OpenAI | A1 | R1 |
| --- | --- | --- | --- | --- | --- | --- |
| replace-assistant | #14 (400) | False | True | #31 (400) | False | True |
| restore-assistant | #16 | **True** | True | #33 | **True** | True |
| omit-result | #17 | True | False | #34 | True | False |
| restore-result | #19, #20 | True | **True** | #36, #37 | True | **True** |
| stub-result | #21, #22 | True | False | #38, #39 | True | False |
| restore-result | #23, #24 | True | **True** | #40, #41 | True | **True** |
| omit-pair | #25, #26 | (gone) | (gone) | #42, #43 | (gone) | (gone) |
| restore-pair | #27 | **True** | **True** | #44 | **True** | **True** |

Raw Anthropic bytes for one message also depend on whether it is the last user message, which carries the moving `cache_control` breakpoint. The table uses a baseline in which R1 is not the last message.

Two other effects of an edit:
- It breaks the cache from the edited item onward. The omit-result request kept 3 of 16 items. This is expected (PRD NFR Cache stability).
- After a restore, the next request reuses the full prefix again.

**This is the PRD M0 exit criterion.** The throwaway extension omits one entry (R1) and restores it byte-exactly.

## Live run: OpenAI-compatible gateway, gpt-5.6-luna

**Live results.** These came from the OpenAI Responses API (`POST /v1/responses`) on a third-party OpenAI-compatible gateway, not api.openai.com. The model was `openai/gpt-5.6-luna`, run with `--thinking low`. pi 1.0.0's built-in `openai` provider was pointed at the gateway with `pi.registerProvider("openai", {baseUrl: $OPENAI_BASE_URL})`, so the request builder is the stock one. No request headers were captured, and neither the key nor the gateway address is in any file.

**Why this model.** The coordinator named `gpt-5.4-mini`, but the gateway refused it:
- On `/v1/responses`, `gpt-5.4-mini`, `gpt-5.4`, `gpt-5.2` and `gpt-5.3-codex-spark` each answered `model_not_found`: "The '<model>' model is not supported when using Codex with a ChatGPT account".
- On `/v1/chat/completions`, `gpt-5.4-mini` answered `rate_limit_error` ("All available accounts are currently rate-limited") 6 times over about 4 minutes.
- `gpt-5.6-luna` completed on `/v1/responses`. It uses the same wire format (`openai-responses`) as the mock runs above.

Commands, with `OPENAI_API_KEY` and `OPENAI_BASE_URL` exported from the user's env file:
```sh
SPIKE_MOCK_URL= SPIKE_MODELS=openai/gpt-5.6-luna SPIKE_PI_ARGS="--thinking low" spike/run-meter.sh
SPIKE_MOCK_URL= SPIKE_MODELS=openai/gpt-5.6-luna SPIKE_PI_ARGS="--thinking low" spike/run-omit-restore.sh
python3 spike/restore_check.py spike/out/omit-restore.jsonl
```

The runs made 4 requests for the meter and 21 for omit/restore. pi's reported cost is under $0.01 in total. The `#n` numbers below are payload indexes in the capture file. capture.ts logs the response status and each assistant message's `usage` and `errorMessage`.

### Live (a): meter

All 4 requests returned HTTP 200 with no error. The model called bash, and pi sent the meter right after the result. Request 2, input items 2 to 4:
```json
{"type":"function_call","id":"fc_…","call_id":"call_8f6d…","name":"bash","arguments":"{\"command\":\"echo one\",\"timeout\":60}"},
{"type":"function_call_output","call_id":"call_8f6d…","output":"one\n"},
{"role":"user","content":[{"type":"input_text","text":"[meter 1] ctx 1234/200000 tok, cached 90%, $0.01, 3s, turn 0, jobs 0"}]}
```

The payloads are append-only: `instructions` and `tools` stay byte-equal, and each request's `input` starts with every item of the request before it (2/2, 5/5, 8/8).

`usage` as reported by the gateway. pi's `input` is the uncached part, so prompt tokens = input + cacheRead.

| Request | Prompt tokens | Cached (`cacheRead`) | Previous request's prompt tokens | Share of previous covered |
| --- | --- | --- | --- | --- |
| 1 (turn A, tool call) | 4736 | 0 | — | — |
| 2 (turn A, after tool result + meter 1) | 4810 | 4608 | 4736 | 97.3% |
| 3 (turn B prompt, meter 1 in history) | 4863 | 4608 | 4810 | 95.8% |
| 4 (turn B, after tool result + meter 2) | 4937 | 4736 | 4863 | 97.4% |

The gateway does report cached tokens. Every cached count is a multiple of 128 and covers the previous request to within 128 to 256 tokens. The meter therefore does not move the prefix, and **the D18 fallback is not triggered**. Caching on the gateway is best-effort, though. In the omit/restore run, the first request after `omit-result` (prompt 5030 tokens) reported `cacheRead` 0, even though its first items were unchanged.

### Live (b): replace, omit, stub and restore

Targets: A1 = entry `c5053563` (the first assistant entry, holding one `function_call`), and R1 = entry `5a7f3df6` (its result).

| Step | Request(s) after the edit | HTTP / error | What the request held |
| --- | --- | --- | --- |
| replace-assistant | #3, #4 | 200, 200 | A1 became `{"type":"message","role":"assistant","content":[{"type":"output_text","text":"[spike: assistant entry replaced]"}],"id":"msg_pi_1"}`, followed by `function_call_output` `call_…ff5746`, which has **no matching `function_call`** |
| restore-assistant | #5, #6 | 200, 200 | function_call back. The first 4 input items are byte-equal to #2 |
| omit-result (`null`) | #7, #8 | 200, 200 | pi's placeholder `{"type":"function_call_output","call_id":"call_…ff5746","output":"No result provided"}` |
| restore-result | #9, #10, #11 | connection error, then 200, 200 | R1 byte-equal to #2. #9 failed with pi's `Connection error.`, and the retry #10 had the same payload |
| stub-result | #12, #13 | 200, 200 | `{"type":"function_call_output","call_id":"call_…ff5746","output":"[omitted 5a7f3df6: bash result, 2 tokens; context_edit restore 5a7f3df6 brings it back]"}` |
| restore-result | #14, #15 | 200, 200 | R1 byte-equal to #2 |
| omit-pair (A1 and R1 `null`) | #16, #17 | 200, connection error | A1 and R1 both gone. #17 was a transient connection error, and the next request (#18) carried the restore |
| restore-pair | #18, #19, #20 | 200, connection error, 200 | A1 and R1 byte-equal to #2 (#18, #20) |

`restore_check.py` printed `A1==base:True R1==base:True` for #5, #6, #10, #11, #14, #15, #18 and #20.

Results:
- **Accepted live:** the stub, the `null` omit (with pi's placeholder), the omit-pair, and every restore. The three `Connection error.` responses came from the gateway's transport. Each retry or next request with the same structure returned 200, so they are not validation rejections.
- **Not rejected live:** the orphaning replace was **accepted** (HTTP 200 for #3 and #4), even though the request holds a `function_call_output` with no `function_call`. This gateway does not apply the pairing rule that the mock applies, and the OpenAI API is documented to apply. Rejection of the orphaning replace is therefore **not confirmed live**. It rests on the documented rule and the mock. The answer for D20 does not change: the structure is invalid (FR-8), so a replace on an assistant entry with tool calls must still be refused. api.openai.com and Anthropic were not run live.

## (c) Extension keys in pi settings

Command: `spike/run-probe.sh`. It uses a temp agent dir that stands in for `~/.pi/agent` and a temp project `spike/out/proj`:

- global `settings.json`: `{"freehand":{"mode":"off","meter_top_n":5,"nested":{"g":1,"both":"global"}},"quietStartup":true}`
- project `.pi/settings.json`: `{"freehand":{"mode":"on","nested":{"p":2,"both":"project"}}}`

`spike/probe.ts` logs `pi.getSettings().freehand` from `session_start`.

| Run | `getSettings().freehand` |
| --- | --- |
| `--approve` (trusted project) | `{"mode":"on","meter_top_n":5,"nested":{"g":1,"both":"project","p":2}}` |
| `--no-approve` | `{"mode":"off","meter_top_n":5,"nested":{"g":1,"both":"global"}}` |

pi keeps unknown top-level keys and deep-merges project over global, nested objects included. Project settings apply only when the project is trusted. Calling `pi.getSettings()` in the extension factory throws `Extension runtime not initialized. Action methods cannot be called during extension loading.` It works from `session_start` on.

## (d) A late `bash` registered from a command

`spike/probe.ts` registers `/spike-on`, which calls `pi.registerTool({name: "bash", ...})` with params `command`, `timeout` and `detach`. Its `execute()` returns `SPIKE-BASH ran: <cmd>`.

Command: part of `spike/run-probe.sh`, `pi -p "before RUN:echo builtin" "/spike-on" "after RUN:echo ours"`, for each model.

| Request | Tools | bash properties | bash description |
| --- | --- | --- | --- |
| Anthropic #47, #48 (before) | read, bash, edit, write, `__pi_deferred_placeholder__` | command, timeout | built-in |
| Anthropic #49, #50 (after) | read, edit, write, bash | command, timeout, detach | `SPIKE bash override. Runs a command.` |
| OpenAI #51, #52 (before) | read, bash, edit, write | command, timeout | built-in |
| OpenAI #53, #54 (after) | read, edit, write, bash | command, timeout, detach | ours |

The tool result after the override is ours (Anthropic #50): `{"type":"tool_result","tool_use_id":"toolu_mock_49","content":"SPIKE-BASH ran: echo ours"}`. The override therefore works when registered late, from the next request. The `/spike-on` text itself is not sent to the model.

Side effects of the late registration:
- pi moves `bash` to the end of the tools array.
- The top-level `system` stays byte-equal (#47 = #49).
- pi adds a mid-conversation `system` (Anthropic) or `developer` (OpenAI) message: `Updated system prompt section "tools": <tools> - read ... - edit ... - write ...`. The new bash is not listed because it has no prompt snippet.

All of these change the request after the switch, which the PRD's Cache stability NFR already allows for a mode change.

**Built-in bash in pi 1.0.0** (Anthropic #47):
```json
{"name":"bash","description":"Execute a bash command in the current working directory. Returns stdout and stderr. Output is truncated to last 2000 lines or 50KB (whichever is hit first). If truncated, full output is saved to a temp file. Optionally provide a timeout in seconds.","strict":true,"input_schema":{"type":"object","required":["command","timeout"],"properties":{"command":{"type":"string","description":"Shell command to execute"},"timeout":{"anyOf":[{"type":"number","description":"Timeout in seconds (optional, no default timeout)"},{"type":"null"}]}},"additionalProperties":false}}
```

## (e) Entry ids

From the `turn_end` events logged by `spike/probe.ts` (`spike/out/probe.jsonl`), Anthropic session:
```json
{"messageEntryId":"cfa26758","toolResultEntryIds":["248381d5"],"sourceEntryIds":["model_change:41608539","thinking_level_change:30dc00ac","message:19cdf7c6","message:b789dcd0","message:cfa26758","message:248381d5"],"toolCallIds":["toolu_mock_47"]}
```
- `messageEntryId`, `toolResultEntryIds` and `contextEntries[].sourceEntry.id` share one id space. Each id is a pi session entry id of 8 lowercase hex characters.
- `contextEntries` also holds state-only entries such as `model_change` and `thinking_level_change`, which have 0 projected messages.
- `toolCallId` is the provider id: `toolu_…` on Anthropic, `call_…|fc_…` on OpenAI.

**Visibility.** None of the 34 entry ids logged in the probe runs appears anywhere in the payloads (requests #45–#54, full JSON search). The model sees only provider tool-call ids. An entry id therefore reaches the model only if the extension writes it: in the meter's largest-entries list, and in an omit stub such as `[omitted d1f0d2e0: …]`.

## Files

| File | Purpose |
| --- | --- |
| `spike/pi.sh` | Runs pi 1.0.0 with an isolated agent dir against the mock |
| `spike/capture.ts` | Payload capture and mock redirect |
| `spike/mock-provider.mjs` | Local Anthropic/OpenAI stand-in: records, validates pairing, simulates the cache prefix |
| `spike/hello.ts` | Harness smoke test |
| `spike/meter.ts`, `spike/run-meter.sh` | (a) |
| `spike/omit-restore.ts`, `spike/run-omit-restore.sh`, `spike/restore_check.py` | (b) |
| `spike/probe.ts`, `spike/run-probe.sh` | (c), (d), (e) |
| `spike/show.py` | Request digest |
