# A/B evaluation (M3)

This page describes how to run the A/B test in [PRD.md](PRD.md#evaluation-plan) and how to turn the results into the metrics table and a decision for each model. `scripts/ab-report.ts` does the second part. It is a dev script: it is not in the npm package.

## 1. Set the mode for each run

Arm A is default pi. Arm B is pi with freehand-ext on. The mode key is the only difference between the arms. Install the extension for both arms, so the same pi binary and the same packages run both.

The runner sets the mode at session start, through the settings key, before it starts pi:

```json
{ "freehand": { "mode": "off" } }
```

for arm A, and `"mode": "on"` for arm B. Put it in the project settings of the task's sandbox (`<project>/.pi/settings.json`, trusted project) or in the global settings of the run (`$PI_CODING_AGENT_DIR/settings.json`). Do not use `/freehand` during a run. A session with a mode change from the slash command is not valid for the A/B test, and the script excludes it.

Keep the run log for arm B. By default the extension writes `<session-id>.freehand.jsonl` next to the session file; set `log_path` to put it somewhere else. Arm A writes no run log (the mode is off, so the extension does nothing).

Use the `compact` overflow policy for both arms, as in normal unattended runs.

## 2. Write the results file

After each run, the runner checks the task (tests or the eval skill) and appends one line to a results JSONL file:

| Field | Type | Meaning |
| --- | --- | --- |
| `task` | string | Task id |
| `model` | string | Model id, the same string for both arms |
| `arm` | `"A"` or `"B"` | Arm |
| `repeat` | number | Repeat number (1 to 3) |
| `pass` | boolean | Result of the task check |
| `session_file` | string | pi session file (`.jsonl`) of the run |
| `run_log` | string, optional | Run log of the run. Required for arm B. |

Relative paths resolve against the folder of the results file. Example line:

```json
{"task":"t1","model":"claude-opus-5-5","arm":"B","repeat":1,"pass":true,"session_file":"sessions/2026-12-01_abc.jsonl","run_log":"sessions/abc.freehand.jsonl"}
```

[test/fixtures/ab/results.jsonl](../test/fixtures/ab/results.jsonl) is a full example with its session files and run logs.

## 3. Run the script

```sh
node scripts/ab-report.ts --results results.jsonl          # tables and decisions
node scripts/ab-report.ts --results results.jsonl --json   # the same data as JSON
```

The script reads, for each run:

- From the pi session file (both arms): the sum of `usage` on assistant messages and on `usage` entries (input, output, cache read, cache write, `cost.total`), and the wall time from the first user message to the last assistant message.
- From the run log (arm B): edits, tokens removed by edits, timeouts and detached jobs from the `turn` records; the number of `overflow` records; and whether a `mode` record has source `command`.

## 4. Read the output

The first line, `excluded (mode change): N`, counts runs whose run log holds a `mode` record with source `command`. These runs are left out of everything below.

The table is printed twice: **All runs**, then **Runs without an overflow event** (arm B runs with at least one `overflow` record removed). Each row is one model and arm, averaged over its tasks and repeats:

| Column | Meaning |
| --- | --- |
| `runs` | Runs in the row |
| `pass %` | Runs that pass ÷ runs, in percent |
| `cost $/task` | Mean USD per run, from provider usage in the session file |
| `wall s` | Mean wall time per run, in seconds |
| `cache hit` | Cache read tokens ÷ (input + cache read + cache write tokens), over all runs in the row |
| `edits/task` | Mean `context_edit` calls per run (arm B) |
| `removed tok/task` | Mean tokens removed by edits per run (arm B) |
| `overflows/task` | Mean overflow events per run (arm B) |

Arm A shows `-` in the arm-B columns. The JSON output also has the mean timeouts and detached jobs per run.

After each table, one `decision <model>: adopt B` or `decision <model>: keep A` line per model applies the PRD rule: adopt B if its pass rate is not lower than arm A by more than 2 points and its cost is at most 0.8 × arm A. The reason in brackets gives both pass rates, both costs and the cost ratio. A model without runs in both arms keeps A. The rule is meant for frontier models; for the lower-tier control model, read its decision as the check that the paper's expectation (arm B loses) holds.
