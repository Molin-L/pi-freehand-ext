#!/bin/sh
# Throwaway M0 spike (a): two prompts (each with one tool call) per provider,
# same session, meter.ts loaded. Output: spike/out/meter.jsonl, mock-requests.jsonl.
cd "$(dirname "$0")/.." || exit 1
for m in anthropic/claude-opus-5-5 openai/gpt-6.1-sol; do
  s=spike/out/sess-meter-$(echo "$m" | cut -d/ -f1)
  rm -rf "$s"
  curl -s "${SPIKE_MOCK_URL:-http://127.0.0.1:47811}/reset" >/dev/null
  echo "== $m"
  spike/pi.sh -p --session-dir "$s" -e spike/meter.ts --model "$m" "turn A RUN:echo one" </dev/null
  spike/pi.sh -p -c --session-dir "$s" -e spike/meter.ts --model "$m" "turn B RUN:echo two" </dev/null
done
