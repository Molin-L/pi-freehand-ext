#!/bin/sh
# Throwaway M0 spike: run pi 1.0.0 (not the machine default) against the mock
# provider, with an isolated agent dir so ~/.pi/agent settings and packages
# are not loaded or changed.
#   SPIKE_AGENT_DIR  agent dir to use (default spike/out/agent)
#   SPIKE_MOCK_URL   mock base URL (default http://127.0.0.1:47811; set to "" for live keys)
here=$(cd "$(dirname "$0")" && pwd)
PI_BIN=${PI_BIN:-$HOME/.pi/agent/install/releases/1.0.0/node_modules/.bin/pi}
export PI_CODING_AGENT_DIR=${SPIKE_AGENT_DIR:-$here/out/agent}
export SPIKE_MOCK_URL=${SPIKE_MOCK_URL-http://127.0.0.1:47811}
if [ -n "$SPIKE_MOCK_URL" ]; then
  export ANTHROPIC_API_KEY=mock OPENAI_API_KEY=mock
fi
mkdir -p "$PI_CODING_AGENT_DIR"
exec "$PI_BIN" --offline --no-extensions --no-skills --no-prompt-templates --no-context-files "$@"
