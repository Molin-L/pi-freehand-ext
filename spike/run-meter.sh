#!/bin/sh
# Throwaway M0 spike (a): two prompts (each with one tool call) per provider,
# same session, meter.ts loaded. SPIKE_MODELS overrides the model list;
# SPIKE_MOCK_URL= (empty) runs live (see spike/pi.sh). Extra pi args: SPIKE_PI_ARGS. Output: spike/out/meter.jsonl, mock-requests.jsonl.
cd "$(dirname "$0")/.." || exit 1
for m in ${SPIKE_MODELS:-anthropic/claude-opus-5-5 openai/gpt-6.1-sol}; do
  s=spike/out/sess-meter-$(echo "$m" | cut -d/ -f1)
  rm -rf "$s"
  [ -n "${SPIKE_MOCK_URL-x}" ] && curl -s "${SPIKE_MOCK_URL:-http://127.0.0.1:47811}/reset" >/dev/null
  echo "== $m"
  spike/pi.sh $SPIKE_PI_ARGS -p --session-dir "$s" -e spike/meter.ts --model "$m" "Call the bash tool once with the command: echo one. Then reply with the single word done. RUN:echo one" </dev/null
  spike/pi.sh $SPIKE_PI_ARGS -p -c --session-dir "$s" -e spike/meter.ts --model "$m" "Call the bash tool once with the command: echo two. Then reply with the single word done. RUN:echo two" </dev/null
done
