#!/usr/bin/env bash
# The HTTP capability, against a real server rather than a stub: chunked
# framing, a body too large to move over the FFI, and every failure code.
set -uo pipefail
cd "$(dirname "$0")/.."

PORT="${MULLION_TEST_PORT:-47599}"
echo "network (port $PORT)"

python3 tests/net/server.py "$PORT" >/dev/null 2>&1 &
SRV=$!
trap 'kill $SRV 2>/dev/null' EXIT

# Wait for the listener rather than guessing at a delay.
for _ in $(seq 1 200); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/hello" && break
done

SDL_VIDEODRIVER=offscreen MULLION_TEST_PORT="$PORT" ./out/net
