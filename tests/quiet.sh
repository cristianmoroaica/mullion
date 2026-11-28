#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Callbacks that call unchanged() do not repaint: a 10 ms interval and a
# request answered while idle leave the window at its first frame; a timer that
# changes state repaints once, and invalidate() after unchanged() still does.
set -uo pipefail
cd "$(dirname "$0")/.."

port=$((47000 + RANDOM % 900))
python3 tests/net/server.py "$port" >/dev/null 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null' EXIT
for _ in 1 2 3 4 5 6 7 8 9 10; do
  curl --silent --fail "http://127.0.0.1:$port/hello" >/dev/null && break
  sleep 0.2
done

out=$(QUIET_URL="http://127.0.0.1:$port/hello" SDL_VIDEODRIVER=offscreen timeout 20 ./out/quiet 2>/dev/null | grep '^quiet:' | tr '\n' ';')
want="quiet:http:ok;quiet:idle:frames=1:ticks=many;quiet:changed:frames=2;quiet:invalidated:frames=3;"
if [ "$out" = "$want" ]; then
  echo "  ok   quiet callbacks leave the frame; changes and invalidate() repaint"
  echo "quiet: 1 passed, 0 failed"
else
  echo "  FAIL quiet callbacks"
  echo "       expected: $want"
  echo "       actual:   $out"
  echo "quiet: 0 passed, 1 failed"
  exit 1
fi
