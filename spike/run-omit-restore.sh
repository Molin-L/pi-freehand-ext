#!/bin/sh
# Throwaway M0 spike (b): one session per provider; each prompt runs one tool
# call, and the edit chosen by SPIKE_STEP is written at that prompt's first
# turn_end, so it shows in the same prompt's second request.
# SPIKE_MODELS overrides the model list; SPIKE_MOCK_URL= (empty) runs live.
# Extra pi args: SPIKE_PI_ARGS.
cd "$(dirname "$0")/.." || exit 1
steps="none replace-assistant restore-assistant omit-result restore-result stub-result restore-result omit-pair restore-pair"
for m in ${SPIKE_MODELS:-anthropic/claude-opus-5-5 openai/gpt-6.1-sol}; do
  s=spike/out/sess-omit-$(echo "$m" | cut -d/ -f1)
  rm -rf "$s"
  [ -n "${SPIKE_MOCK_URL-x}" ] && curl -s "${SPIKE_MOCK_URL:-http://127.0.0.1:47811}/reset" >/dev/null
  echo "== $m"
  first=1
  for st in $steps; do
    echo "-- step $st"
    if [ $first = 1 ]; then c=""; first=0; else c="-c"; fi
    SPIKE_STEP=$st spike/pi.sh $SPIKE_PI_ARGS -p $c --session-dir "$s" -e spike/omit-restore.ts --model "$m" "Step $st. Call the bash tool once with the command: echo $st. Then reply with the single word done. RUN:echo $st" </dev/null 2>&1 | tail -3
  done
done
