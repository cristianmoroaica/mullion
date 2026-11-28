#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# The HTTP and WebSocket capabilities, against real servers rather than stubs:
# chunked framing, a body too large to move over the FFI, every failure code,
# and the same again over TLS with a CA minted for the run.
set -uo pipefail
cd "$(dirname "$0")/.."

PORT="${MULLION_TEST_PORT:-47599}"
PORT_WS="${MULLION_TEST_WS_PORT:-47601}"
PORT_TLS="${MULLION_TEST_TLS_PORT:-47603}"
PORT_ROGUE="${MULLION_TEST_TLS_ROGUE_PORT:-47605}"
PORT_WRONG="${MULLION_TEST_TLS_WRONGNAME_PORT:-47607}"
PORT_WSS="${MULLION_TEST_WSS_PORT:-47609}"
PORT_WSS_ROGUE="${MULLION_TEST_WSS_ROGUE_PORT:-47611}"

certs=$(mktemp -d /tmp/mullion-certs.XXXX)
bash tests/net/certs.sh "$certs"

pids=()
cleanup() { kill "${pids[@]}" 2>/dev/null; rm -rf "$certs"; }
trap cleanup EXIT

serve() {   # script port [cert key]
  python3 "$@" >/dev/null 2>&1 &
  pids+=($!)
}
serve tests/net/server.py   "$PORT"
serve tests/net/server.py   "$PORT_TLS"   "$certs/server.crt"    "$certs/server.key"
serve tests/net/server.py   "$PORT_ROGUE" "$certs/rogue.crt"     "$certs/rogue.key"
serve tests/net/server.py   "$PORT_WRONG" "$certs/wrongname.crt" "$certs/wrongname.key"
serve tests/net/wsserver.py "$PORT_WS"
serve tests/net/wsserver.py "$PORT_WSS"       "$certs/server.crt" "$certs/server.key"
serve tests/net/wsserver.py "$PORT_WSS_ROGUE" "$certs/rogue.crt"  "$certs/rogue.key"

# Wait for every listener rather than guessing at a delay.
listening() {
  python3 -c "
import socket,sys
s=socket.socket(); s.settimeout(0.2)
sys.exit(0 if s.connect_ex(('127.0.0.1',$1))==0 else 1)"
}
for p in "$PORT" "$PORT_TLS" "$PORT_ROGUE" "$PORT_WRONG" "$PORT_WS" "$PORT_WSS" "$PORT_WSS_ROGUE"; do
  for _ in $(seq 1 200); do listening "$p" && break; sleep 0.05; done
done

# A zero exit alone is not proof that the intended fixture ran: parallel builds
# once linked the unit entry point into out/net, and that unrelated executable
# also exited successfully. Each network binary prints a unique final marker.
checked() {  # marker, command...
  local marker="$1" output run_status
  shift
  output=$("$@" 2>&1)
  run_status=$?
  printf '%s\n' "$output"
  if [ "$run_status" -ne 0 ] ||
     ! printf '%s\n' "$output" | grep -Eq "^${marker}: [0-9]+ passed, 0 failed$"; then
    echo "  FAIL $marker test executable did not report its completion marker"
    return 1
  fi
}

# SSL_CERT_FILE is OpenSSL's own way of naming the trust store. It replaces the
# system store for these processes rather than relaxing verification, which is
# why a certificate the CA did not sign still has to be refused below.
export SSL_CERT_FILE="$certs/ca.crt"

echo "network (port $PORT, tls $PORT_TLS)"
checked http env SDL_VIDEODRIVER=offscreen MULLION_TEST_PORT="$PORT" \
  MULLION_TEST_TLS_PORT="$PORT_TLS" MULLION_TEST_TLS_ROGUE_PORT="$PORT_ROGUE" \
  MULLION_TEST_TLS_WRONGNAME_PORT="$PORT_WRONG" ./out/net || exit 1

echo "websocket (port $PORT_WS, tls $PORT_WSS)"
checked websocket env SDL_VIDEODRIVER=offscreen MULLION_TEST_PORT="$PORT_WS" \
  MULLION_TEST_WSS_PORT="$PORT_WSS" MULLION_TEST_WSS_ROGUE_PORT="$PORT_WSS_ROGUE" ./out/ws || exit 1

echo
echo "websocket: the size ceiling"
checked websocket env SDL_VIDEODRIVER=offscreen MULLION_TEST_PORT="$PORT_WS" \
  MULLION_WS_OVERSIZE=1 MULLION_WS_MAX_MSG=65536 ./out/ws || exit 1

echo
echo "websocket: the size ceiling over tls"
checked websocket env SDL_VIDEODRIVER=offscreen MULLION_TEST_PORT="$PORT_WSS" MULLION_TEST_TLS=1 \
  MULLION_WS_OVERSIZE=1 MULLION_WS_MAX_MSG=65536 ./out/ws
