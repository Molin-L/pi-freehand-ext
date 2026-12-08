# freehand-ext

A [pi](https://pi.dev) extension that brings the [FreeHand](https://github.com/microsoft/FreeHand) minimal-harness design to pi, without replacing pi.

> **Status:** design stage. See the PRD for requirements. Nothing is implemented yet.

## Why

Most harnesses make decisions for the model: the prompt sets the method, fixed timeouts set how commands run, and compaction decides what the model keeps. The [FreeHand paper](https://arxiv.org/abs/2612.02442) reports that frontier models do better with fewer presets: a mean gain of 5.1 points at 49% lower cost across 11 settings. freehand-ext adds that behavior to pi as one extension, so pi, its sessions and the nightshift RPC contract stay as they are.

## What it does (when the mode is on)

- **Minimal system prompt.** A runtime description of at most 250 words, with no method or workflow. The prompt plus tool schemas is at most 600 tokens.
- **Two tools only:** `bash` and `context_edit`. All other tools are removed.
- **`bash`** takes a timeout that the model sets (with a hard ceiling), a `detach` flag for background jobs, and an output cap that writes the full output to a file.
- **`context_edit`** lets the model `omit`, `replace` or `restore` context entries through pi 0.87 context edits. Raw history stays on disk, and tool call/result pairs stay valid.
- **Meter.** A short block after each tool result shows context size, cached share, cost, time, turn, running jobs, and the largest entries.
- **No automatic compaction.** An overflow policy (`compact` or `fail`) applies only on a hard overflow.
- **Run log.** One JSONL record per turn, for A/B evaluation.

When the mode is off, the extension has no effect. Provider requests are byte-identical to pi without it.

## Requirements

- pi 0.87.0 or later
- Providers: Anthropic, OpenAI
- Frontier models only. Lower-tier models should keep the default pi setup.

> **Safety:** the extension adds no sandbox. Use it only in nightshift sandboxes or trusted folders.

## Usage

Turn the mode on or off with a CLI flag, a slash command, or the `mode` settings key. Nightshift selects the mode for each run through the settings key.

## Configuration

One settings file. A project-level file overrides the global file.

| Key | Default | Meaning |
| --- | --- | --- |
| `mode` | `off` | `on` or `off` |
| `prompt_file` | bundled | Path to the runtime description |
| `timeout_ceiling_s` | `3600` | Hard limit for one foreground bash call |
| `output_cap_bytes` | `32768` | Output kept in a bash result |
| `meter_top_n` | `5` | Largest entries listed in the meter |
| `overflow_policy` | `compact` | `compact` or `fail` |
| `log_path` | session folder | Location of the JSONL run log |

## Evaluation

The decision to make it a default depends on an A/B test (default pi vs. freehand-ext, same model, same tasks) on 30 to 50 nightshift tasks, not on the paper's numbers. Arm B is adopted for a model if its pass rate is at most 2 points lower and its cost is at most 0.8× arm A.

## References

- [microsoft/FreeHand](https://github.com/microsoft/FreeHand)
- [FreeHand paper, arXiv 2612.02442](https://arxiv.org/abs/2612.02442)
- [pi 0.87.0 release notes](https://pi.dev/news/releases/0.87.0)
