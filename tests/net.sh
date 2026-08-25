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

SDL_VIDEODRIVER=offscreen MULLION_TEST_PORT="$PORT" ./out/net || exit 1

PORT_WS="${MULLION_TEST_WS_PORT:-47601}"
echo "websocket (port $PORT_WS)"
python3 tests/net/wsserver.py "$PORT_WS" >/dev/null 2>&1 &
WSRV=$!
trap 'kill $SRV $WSRV 2>/dev/null' EXIT
for _ in $(seq 1 200); do
  python3 -c "
import socket,sys
s=socket.socket(); s.settimeout(0.2)
sys.exit(0 if s.connect_ex(('127.0.0.1',$PORT_WS))==0 else 1)" && break
done
SDL_VIDEODRIVER=offscreen MULLION_TEST_PORT="$PORT_WS" ./out/ws || exit 1

echo
echo "websocket: the size ceiling"
SDL_VIDEODRIVER=offscreen MULLION_TEST_PORT="$PORT_WS" \
  MULLION_WS_OVERSIZE=1 MULLION_WS_MAX_MSG=65536 ./out/ws
