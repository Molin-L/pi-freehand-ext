# PRD: freehand-ext — FreeHand-style minimal harness as a pi extension

Dec 8, 2026 · @Molin Liu

## Summary

freehand-ext is one pi extension. It applies the FreeHand harness design to pi. It does not replace the harness. The goal is a lower cost and a higher task score with frontier models, at a small engineering cost.

## Problem

Most agent harnesses make decisions for the model. The prompt sets the method. Fixed timeouts set how commands run. Compaction at a threshold sets what the model keeps.

The FreeHand paper (arXiv 2612.02442) reports that frontier models do better with fewer presets. It gives the model a shell, control of its own context, and a meter. It reports a mean gain of 5.1 points at 49% lower cost across 11 settings. With lower-tier models, first-party harnesses win.

A move to the FreeHand Python runtime has a high cost. Unattended runs drive pi over RPC. Sessions, sandboxes and tooling depend on pi. Pi 0.87 added append-only context edits and lifecycle hooks. Thus, an extension can supply the FreeHand behavior inside pi.

## Goals

1. Give the model the four FreeHand controls inside pi: a short system prompt, one shell, control of its own context, and a meter after each turn.
2. Keep pi as the harness. Make no fork of pi core. Make no change to the pi RPC contract.
3. Make the mode easy to turn on and off for each session, so that A/B tests are simple.
4. Measure the result on Molin's own tasks before any default change.

## Non-goals

- A port of the FreeHand CLI, web UI or desktop app.
- A sandbox or approval layer. The sandbox that runs pi supplies isolation.
- Support for lower-tier models. Those models keep the default pi setup.
- Automatic summarization or pruning that the harness decides. The model decides.
- Exact reproduction of the paper's benchmark numbers.
- A third tool for images or files in v1. bash and context\_edit are the full tool set. Revisit this only if the A/B tasks need image input.

## Users and use cases

| User | Use case | Entry point |
| --- | --- | --- |
| Molin, interactive | Long coding or infra sessions with a frontier model in the pi TUI | Install the package; turn on the mode with a flag or a command |
| Unattended runner | Milestone tasks in a sandbox, driven over pi RPC | Load the extension in the sandbox pi config; select the mode for each run |
| Eval routine | A/B runs: default pi vs. freehand-ext, same model, same tasks | Same as the unattended runner, with the mode as the only variable |

## Functional requirements

Each requirement applies only when the mode is on. When the mode is off, the extension has no effect.

| ID | Requirement | Acceptance criteria |
| --- | --- | --- |
| FR-1 | Minimal system prompt. Replace the pi default system prompt with a runtime description of at most 250 words. It states the shell, the working directory, the meter fields, the context\_edit contract and the job mechanism. It gives no method or workflow. | The first provider request holds the new prompt only. System prompt plus tool schemas is at most 600 tokens. |
| FR-2 | Tool set. The active tools are bash and context\_edit. The extension removes all other tools, including tools from other extensions. | The provider request holds exactly two tool schemas. |
| FR-3 | Model-set timeout. bash takes an optional timeout argument in seconds. The model sets it for each call. Without a value, or with zero or less, a configured default applies. A configured hard ceiling applies. On timeout, the extension kills the process group and returns the partial output and the exit status. | A call with timeout 2 on a 10 s command returns in about 2 s with partial output. No call runs past the ceiling. |
| FR-4 | Detached jobs. bash takes a detach flag. A detached call starts the command in its own process group. It returns at once with a job id, the PID and a log file path. The model monitors and stops jobs with bash. | A detached 60 s job returns in less than 1 s. The log file grows. At session end, the extension stops all jobs that are still running. |
| FR-5 | Output cap. bash keeps at most a configured number of bytes of output in the result. It writes the full output to a file and gives the path. | A 10 MB output gives a capped result plus a file path. The file holds all 10 MB. |
| FR-6 | Meter. After each tool result, the extension adds one short meter block at the end. The block is one line in the FreeHand status format. Fields: turn number, context tokens and window size, total input tokens with the cached count, total output tokens, cost so far, elapsed wall time, running jobs, and the N largest context entries with their ids and token sizes. | The meter appears only at the end of the transcript. It never changes an earlier message. It is at most 120 tokens with N = 5. |
| FR-7 | context\_edit tool. Arguments: entry id, operation (omit, replace, restore) and replacement text. The extension writes a pi context edit. Raw history stays on disk. | The next request omits or replaces the entry. The session file keeps the original. restore brings back the original content. |
| FR-8 | Valid message structure. An edit never leaves a tool call without its result, or a result without its call. omit on a tool result replaces it with a one-line stub. omit on an assistant message removes its tool calls and results together. | Provider requests after any edit sequence pass schema validation for Anthropic and OpenAI. |
| FR-9 | Edit limits. The model cannot edit the system prompt or the first user message (the task). | Such a call returns an error and changes nothing. |
| FR-10 | No automatic compaction. The extension turns off pi auto-compaction. On a hard context overflow, it applies the configured overflow policy and writes the event to the meter. | No compaction occurs below the overflow limit. |
| FR-11 | Mode switch. A CLI flag, a slash command and a settings key turn the mode on and off. An unattended runner selects the mode for each run through the settings key. Precedence, highest first: slash command in the session, CLI flag, project settings, global settings. A slash command in the middle of a session applies from the next provider request. | The same pi binary runs both A/B arms. A mode change in a session applies to the next request and writes a record to the run log. |
| FR-12 | Run log. The extension writes one JSONL record for each turn: tokens, cached tokens, cost, edits, tokens removed by edits, timeouts, detached jobs and overflow events. It also writes one record for each mode change. | The eval routine computes all metrics from the log alone. The eval routine can find and exclude sessions that have a mode change. |

## Non-functional requirements

| Area | Requirement |
| --- | --- |
| Token budget | Initial context (system prompt plus tool schemas) is at most 600 tokens. FreeHand reports about 350 tokens. |
| Cache stability | The extension itself never changes the cached prefix. Only edits that the model makes can change it. The meter goes at the end only. Exception: a mode change in the middle of a session replaces the system prompt and the tool set, and thus breaks the cache one time. |
| Overhead | Hook time is less than 5 ms for each turn, without the shell command time. |
| Compatibility | pi 1.0.0 or later. Version 1.0.0 is the tested version. Providers: Anthropic and OpenAI. |
| Safety | The extension adds no sandbox. Use it only in sandboxes or in trusted folders. The hard timeout ceiling and job cleanup at exit are mandatory. |
| Simplicity | TypeScript with no runtime dependencies. Target size is less than 600 lines. |
| Isolation | In a session where the mode was never on, provider requests are byte-identical to requests from pi without the extension. |

## Configuration

One settings file holds all keys. A project-level file overrides the global file. The defaults below are starting values for the first A/B run.

| Key | Default | Meaning |
| --- | --- | --- |
| mode | off | on or off. The A/B variable. |
| prompt\_file | bundled | Path to the runtime description. Lets you tune the prompt without a release. |
| timeout\_default\_s | 120 | Timeout for one foreground bash call when the model gives none. FreeHand uses the same value. |
| timeout\_ceiling\_s | 3600 | Hard limit for one foreground bash call. |
| output\_cap\_bytes | 32768 | Output kept in a bash result. The rest goes to a file. |
| meter\_top\_n | 5 | Number of largest entries that the meter lists. |
| overflow\_policy | compact | compact: run pi compaction once and record it. fail: stop the run with an error. Unattended runs use compact. |
| log\_path | session folder | Location of the JSONL run log. |

## Milestones

Each milestone ends when its exit criteria are met. No dates are set.

| Milestone | Scope | Exit criteria |
| --- | --- | --- |
| M0 Spike | Answer the open questions against pi 1.0.0: the context edit API for extensions, the entry id format, the meter placement, and the arguments of the built-in bash tool. | Each open question has a written answer in this PRD. A throwaway extension omits one entry and restores it. |
| M1 Shell and meter | FR-1 to FR-6 and FR-11: prompt, tool set, bash with timeout, detached jobs and output cap, the meter, and the mode switch. | The acceptance criteria of FR-1 to FR-6 and FR-11 pass. The isolation requirement passes with the mode off. |
| M2 Context control and log | FR-7 to FR-10 and FR-12: context\_edit, message structure, edit limits, overflow policy, and the run log. | The acceptance criteria of FR-7 to FR-10 and FR-12 pass. The CI smoke test runs on pi 1.0.0. |
| M3 A/B run and decision | The evaluation plan below, run through the unattended runner. | The metrics table is filled for each model. The decision rule gives a result for each model. |

## Evaluation plan

The decision to adopt depends on an A/B test on Molin's own tasks, not on the paper's numbers.

**Design**

- Arm A: default pi. Arm B: pi with freehand-ext. The mode key is the only difference.
- The mode is set only at session start, through the settings key. A session with a mode change is not valid for the A/B test.
- Tasks: 30 to 50 milestone tasks with a clear pass/fail check (tests or the eval skill).
- Models: one Anthropic frontier model and one OpenAI frontier model. Add one lower-tier model as a control, because the paper expects arm B to lose there. Molin names the exact model ids before M3.
- Repeats: 3 runs for each task, arm and model. Same sandbox image and the same pi version.
- Overflow policy: compact, the same as normal unattended runs. Report the results with and without the runs that have an overflow event.

**Metrics** (all from the FR-12 run log and the task checks)

| Metric | Definition |
| --- | --- |
| Pass rate | Tasks that pass the check ÷ tasks run |
| Cost | USD for each task, from provider usage |
| Wall time | Time from task start to the final turn |
| Cache hit rate | Cached input tokens ÷ all input tokens |
| Edits | context\_edit calls for each task, and the tokens that they removed |
| Overflows | Overflow events for each task |

**Decision rule**

- Adopt arm B as the default for a frontier model if its pass rate is not lower than arm A by more than 2 points and its cost is at most 0.8 × arm A.
- Keep arm A for any model that does not meet the rule.

## Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Extensions cannot call the context edit API directly | FR-7 blocked | M0 spike. Fallback: write the edit as an entry from a turn\_end handler. Read @tallshort/pi-context-prune-manual-plus for the working method. |
| Model prunes too often or too early | Cache hit rate falls, cost goes up | The meter shows the cached share. The run log tracks edits. Tune the prompt. |
| Model removes data that it needs later | Lower pass rate | The restore operation. Raw history stays on disk. |
| Detached jobs survive the session | Sandbox resource leak | Process groups, cleanup at exit, a jobs field in the meter. |
| pi API changes (0.87 had breaking changes; 1.0.0 is not yet checked) | Extension stops working | M0 checks the 1.0.0 extension API. Add a smoke test to CI on the tested version. |
| Paper result does not hold for these tasks | No gain | The A/B test decides. The cost to stop is one extension. |
| Meter blocks add up over long sessions | Context growth | Small meter (max 120 tokens). The model can omit old meters. |
| Compaction on overflow changes arm B results | A/B data is less clean | The run log records each overflow event. Report results with and without those runs. |

## Open questions

M0 answers the first three questions.

- [x] Does the pi built-in bash already accept a timeout argument? If yes, keep its schema and add only detach and the output cap.
  **Answer (M0):** Yes. In pi 1.0.0 the built-in bash takes `command` and an optional `timeout` in seconds, with no default. It also truncates output to the last 2000 lines or 50 KB and saves the full output to a temp file. It has no detach. We still replace it with our own tool named `bash` (decision D12 of the implementation plan), because detach and our output cap need our own implementation. A same-name override works even when it is registered after startup (answer (d) below).
- [x] Is a context edit visible to the model as an id it can use? Which id format goes in the meter?
  **Answer (M0):** No. pi session entry ids (8 lowercase hex characters, such as `cfa26758`) never appear in a provider request. The model sees only provider tool-call ids. The meter and the omit stubs must therefore print the pi entry id. That is the format the model passes back to context\_edit (answer (e) below).
- [x] Should the meter be a separate custom entry, or text added to the last tool result? Test which form keeps the cache prefix stable.
  **Answer (M0):** A separate `custom_message` entry returned from `turn_end`. pi sends it as a user message right after the tool result, and each request reuses the previous request in full as its prefix. The fallback (text added to the last tool result) is not needed. The local stand-in showed this for both providers. A live run on an OpenAI-compatible gateway (gpt-5.6-luna, Responses API) confirmed it: the meter was accepted, and cached tokens covered 96 to 97% of the previous request. Anthropic is not verified live (answer (a) below).
- [ ] Which exact model ids go in the A/B run: the Anthropic frontier model, the OpenAI frontier model, and the lower-tier control? Owner: Molin, before M3.

### M0 spike answers

The M0 spike ran on pi 1.0.0 with throwaway extensions in `spike/`. No provider keys were available, so pi's built-in `anthropic` (claude-opus-5-5) and `openai` (gpt-6.1-sol) providers were pointed at a local stand-in. The stand-in records each request, checks tool-call pairing by each provider's rule, and simulates the cache prefix. The payloads are the ones pi 1.0.0 would send. Later, (a) and (b) were also run **live** on the OpenAI Responses API through a third-party OpenAI-compatible gateway, model `gpt-5.6-luna`. The gateway refused `gpt-5.4-mini`, `gpt-5.4`, `gpt-5.2` and `gpt-5.3-codex-spark` on `/responses`, and rate-limited `/chat/completions`. **Anthropic is not verified live**, because the gateway has no Anthropic models and no Anthropic key is available. [spike-m0.md](spike-m0.md) has the commands, the request numbers and the payload excerpts.

**(a) Meter as custom\_message.** A `custom_message` entry (customType `freehand-meter`) returned from `turn_end` becomes a user message right after the tool result. On Anthropic it is a second consecutive user message that carries the `cache_control` breakpoint. On OpenAI it is a user `input_text` item after the `function_call_output`. All requests passed pairing validation. In two prompts on each provider, each request reused every item of the previous request, so the cache prefix is stable. The fallback (meter text appended to the last tool result) is not triggered. *Live, OpenAI-compatible gateway, gpt-5.6-luna:* all 4 requests with the meter were accepted (HTTP 200). The payloads were append-only. The cached tokens that `usage` reported were 0, 4608, 4608 and 4736, which cover 97.3%, 95.8% and 97.4% of the previous request (OpenAI caches in 128-token blocks). **The D18 fallback is not triggered.** Gateway caching is best-effort: one later request reported 0 cached tokens with an unchanged prefix. *Not verified live:* Anthropic. If a live Anthropic run rejects the meter or shows that it moves the cache prefix, the fallback applies there.

**(b) Replacement on an assistant entry with tool calls, and restore.** A string replacement on an assistant entry that holds tool calls breaks the structure. pi turns it into one text block, so the tool call disappears and its result is orphaned. Both providers' documented pairing rules forbid this, the local stand-in rejected it on both wire formats, and pi does not repair it. *Live, OpenAI-compatible gateway, gpt-5.6-luna:* the gateway **accepted** the orphaned `function_call_output` (HTTP 200). So a live rejection is not confirmed. The gateway does not enforce the rule, and api.openai.com and Anthropic were not run live. The structure is still invalid under FR-8, so a replace on such an entry must be refused. Other edits keep the structure valid. A `null` edit on a tool result makes pi insert a `"No result provided"` result itself. A one-line stub replacement on a tool result is valid. `null` on the assistant entry and its tool results in one batch is valid. A restore edit `{content: <raw entry content>}` from `sourceEntry` brings back a request message that is byte-equal to the pre-edit one, on both providers. This holds for the assistant entry, the tool result, and the pair. *Live, OpenAI-compatible gateway, gpt-5.6-luna:* the stub, the `null` omit, the omit-pair and all restores were accepted (HTTP 200; three transient connection errors succeeded on retry). Each restored message was byte-equal to the pre-edit one. `turn_end` also fires on a failed turn (`outcome: "error"`), and its edits are applied, so a broken state can be repaired. The spike omitted one tool-result entry and restored it, which meets the M0 exit criterion.

**(c) Extension keys in pi settings.** Yes. `pi.getSettings()` returns an unknown top-level `freehand` object from `settings.json`, deep-merged with project over global. Project `.pi/settings.json` counts only when the project is trusted. `getSettings()` throws during extension loading, and it works from `session_start` on. Under the implementation plan's settings decision (D5), the extension therefore reads a `freehand` object from pi settings instead of its own `freehand.json`.

**(d) A late `bash` override.** A tool named `bash` registered from a slash-command handler after startup replaces the built-in from the next request. The request carries our schema and our `execute()` runs. pi also does three things. It moves `bash` to the end of the tools array. It keeps the top-level system prompt unchanged. It adds a mid-conversation system message, `Updated system prompt section "tools"`. All of this falls under the one-time cache break that the Cache stability NFR allows for a mode change.

**(e) Entry ids.** `turn_end` gives `messageEntryId`, `toolResultEntryIds` and `context.contextEntries[].sourceEntry.id` in one id space: pi session entry ids of 8 lowercase hex characters, such as `cfa26758`. `contextEntries` also holds state-only entries (`model_change`, `thinking_level_change`). None of these ids appears in a provider request. The model can use an entry id only when the meter or an omit stub shows it, so the meter lists entries by this id and context\_edit takes it.

## Decisions

Settled on Dec 8, 2026.

| Topic | Decision |
| --- | --- |
| Overflow policy for unattended runs | compact. The event goes to the meter and the run log. |
| Tool set | bash and context\_edit only. No image or file tool in v1. |
| pi version | 1.0.0 or later. 0.87.0 introduced the features that the extension needs. |
| Milestones | M0 to M3, as in the Milestones section. |
| Decision rule | Final as written: pass rate at most 2 points lower, cost at most 0.8 × arm A. |
| Mode change in a session | Applies from the next provider request. The run log records it. A/B runs set the mode at session start only. |
| Providers in the A/B run | Anthropic and OpenAI. |
| Prompt framing | The prompt states that the approach and the context are the model's to decide, as the FreeHand prompt does. Added after a comparison with the paper and the FreeHand repo. |
| Meter format | The FreeHand status line, with the running jobs and the largest entries added. The entry list stays, because the model needs the ids for context\_edit. |
| Default timeout | 120 s when the model gives none, as in FreeHand. The ceiling stays at 3600 s. |

## Dependencies

- pi 1.0.0 or later (append-only context edits, context\_with\_system, actionable turn\_end; all three arrived in 0.87.0).
- The unattended runner: a way to set the settings key for each run, and the sandbox image.
- The eval skill or task tests for pass/fail checks.

## References

- [microsoft/FreeHand](https://github.com/microsoft/FreeHand): the source harness and its README.
- [FreeHand paper, arXiv 2612.02442](https://arxiv.org/abs/2612.02442): design argument and benchmark results.
- [Pi 0.87.0 release notes](https://pi.dev/news/releases/0.87.0): context edits, context\_with\_system, turn\_end entries.
- [pi-context-prune](https://pi.dev/packages/pi-context-prune): summarization pruning that the harness decides, plus a recovery index.
- [@tallshort/pi-context-prune-manual-plus](https://pi.dev/packages/@tallshort/pi-context-prune-manual-plus): manual pruning on the 0.87 context projection.
- [ttttmr/pi-context](https://github.com/ttttmr/pi-context): checkpoint and compact tools that the model controls.
- [pi-cache-graph](https://pi.dev/packages/pi-context-prune?page=16): cache hit metrics, a source for the meter logic.
