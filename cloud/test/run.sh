#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
node cloud/test/config.mjs
state=$(mktemp -d .local/free-state.XXXXXX)
start_fixture() {
  cloud/node_modules/.bin/wrangler dev --local --config .local/free-test.json \
    --ip 127.0.0.1 --port 19838 --inspector-port 19839 --persist-to "$state" > "$state/server.log" 2>&1 &
  server=$!
  trap 'kill "$server" 2>/dev/null || true' EXIT
  for attempt in {1..40}; do
    kill -0 "$server" || { tail -30 "$state/server.log"; exit 1; }
    if curl --silent --max-time 2 -o /dev/null http://127.0.0.1:19838/; then
      return
    fi
    sleep 1
  done
  exit 1
}
start_fixture
node cloud/test/smoke.mjs "$state/ticket"
kill -INT "$server"
wait "$server" || true
start_fixture
node cloud/test/smoke.mjs "$state/ticket" restart
