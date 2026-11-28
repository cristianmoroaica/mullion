#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
set -uo pipefail
cd "$(dirname "$0")/.."

test_root=$(mktemp -d /tmp/mullion-tray.XXXXXX)
trap 'rm -rf -- "$test_root"' EXIT
status=0

env SDL_VIDEODRIVER=offscreen MULLION_TRAY_TEST=1 \
  timeout 60 ./out/tray || status=1

out=$(env SDL_VIDEODRIVER=offscreen MULLION_TRAY_TEST=1 \
  MULLION_DRIVE="close|tray:open|tray:close-window|tray:finish" \
  timeout 60 ./out/tray-app) || status=1

test "$(printf '%s\n' "$out" | sed -n '1p')" = "ready visible=true" || status=1
test "$(printf '%s\n' "$out" | sed -n '2p')" = "close hidden=true" || status=1
test "$(printf '%s\n' "$out" | sed -n '3p')" = "open visible=true raised=true" || status=1
test "$(printf '%s\n' "$out" | sed -n '4p')" = "window closed" || status=1
test "$(printf '%s\n' "$out" | sed -n '5p')" = "tray finished" || status=1
test "$(printf '%s\n' "$out" | wc -l)" -eq 5 || status=1

# Leave a tray with no windows and no remaining scripted actions. The loop
# must sleep in SDL_WaitEventTimeout, not spin merely because the tray persists.
env SDL_VIDEODRIVER=offscreen MULLION_TRAY_TEST=1 \
  MULLION_DRIVE="tray:close-window" ./out/tray-app >"$test_root/idle.log" 2>&1 &
idle_pid=$!
for _ in $(seq 1 50); do
  [ -r "/proc/$idle_pid/stat" ] && grep -q '^window closed$' "$test_root/idle.log" && break
  sleep 0.02
done
if [ -r "/proc/$idle_pid/stat" ]; then
  before=$(awk '{print $14 + $15}' "/proc/$idle_pid/stat")
  sleep 0.6
  after=$(awk '{print $14 + $15}' "/proc/$idle_pid/stat")
  # One scheduler tick of tolerance covers process accounting jitter.
  test $((after - before)) -le 1 || status=1
else
  status=1
fi
kill "$idle_pid" 2>/dev/null || true
wait "$idle_pid" 2>/dev/null || true

if [ "$status" -eq 0 ]; then
  echo "tray: handles, callbacks, close-to-tray, tray-only lifetime, and idle sleep passed"
else
  echo "tray: public API failed"
fi
exit "$status"
