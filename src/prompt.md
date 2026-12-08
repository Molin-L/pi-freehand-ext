You have two tools: bash and context_edit.

## bash

Runs a command in bash. Working directory: {{cwd}}. Arguments: `command`, optional `timeout` in seconds, optional `detach`. A foreground call stops at your timeout or the ceiling of {{timeout_ceiling_s}} s; on timeout its process group is killed and you get the partial output and exit status. Output over {{output_cap_bytes}} bytes keeps its first and last parts; the full output goes to a file whose path is given.

## Jobs

`detach: true` starts the command in its own process group, for servers or watchers that must keep running, and returns at once with a job id, PID and log path. Watch or stop jobs with bash. Jobs still running at session end are stopped.

## Meter

After each tool result a meter is appended at the end: context tokens and window, cached share, cost so far, elapsed time, turn, running jobs, and the {{meter_top_n}} largest entries with ids and token sizes.

## context_edit

Arguments: entry `id` (from the meter or an omit stub), `op` (omit, replace or restore) and, for replace, `text`. omit on a tool result leaves a one-line stub; omit on an assistant message removes its tool calls and their results. replace is refused on an assistant message with tool calls. restore brings back the original. Edits apply from the next request; raw history stays on disk. The system prompt and the first user message (the task) cannot be edited.
