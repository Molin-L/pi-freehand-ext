#!/bin/sh
# Throwaway M0 spike (c), (d), (e). Uses a temp agent dir (stands in for
# ~/.pi/agent, so the real global settings are not touched) and a temp project.
cd "$(dirname "$0")/.." || exit 1
root=$(pwd)
agent=$root/spike/out/agent-probe
proj=$root/spike/out/proj
rm -rf "$agent" "$proj"
mkdir -p "$agent" "$proj/.pi"
printf '%s\n' '{"freehand":{"mode":"off","meter_top_n":5,"nested":{"g":1,"both":"global"}},"quietStartup":true}' >"$agent/settings.json"
printf '%s\n' '{"freehand":{"mode":"on","nested":{"p":2,"both":"project"}}}' >"$proj/.pi/settings.json"
curl -s "${SPIKE_MOCK_URL:-http://127.0.0.1:47811}/reset" >/dev/null
cd "$proj" || exit 1
for trust in --approve --no-approve; do
  echo "== (c) settings $trust"
  SPIKE_AGENT_DIR=$agent "$root/spike/pi.sh" $trust -p --no-session -e "$root/spike/probe.ts" --model anthropic/claude-opus-5-5 "c probe" </dev/null 2>&1 | tail -2
done
for m in anthropic/claude-opus-5-5 openai/gpt-6.1-sol; do
  echo "== (d)+(e) $m"
  SPIKE_AGENT_DIR=$agent "$root/spike/pi.sh" --approve -p --session-dir "$root/spike/out/sess-probe" -e "$root/spike/probe.ts" --model "$m" \
    "before RUN:echo builtin" "/spike-on" "after RUN:echo ours" </dev/null 2>&1 | tail -4
done
