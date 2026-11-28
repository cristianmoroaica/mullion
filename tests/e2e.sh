#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# End-to-end test: drives the real binary through the real dispatch path.
#
# Runs against SDL's offscreen video driver so the window is exactly the size the
# app asked for. Under a compositor the window is whatever size the tiler decided,
# which makes fixed click coordinates meaningless.
set -uo pipefail
cd "$(dirname "$0")/.."

repo=$(pwd)
test_root=$(mktemp -d /tmp/mullion-e2e.XXXXXX)
trap 'rm -rf -- "$test_root"' EXIT

APP="$repo/out/tasks"
# Run with HOME absent from inside a private directory. The sample app then
# takes its documented local fallback (".") and no parallel suite—or real user
# data under ~/.local/share—can share this fixture.
DATA="$test_root/.local/share/mullion/tasks.txt"
SHOTS="$test_root/shots"
mkdir -p "$SHOTS"
pass=0
fail=0

check() {
  if [ "$2" = "$3" ]; then
    echo "  ok   $1"
    pass=$((pass + 1))
  else
    echo "  FAIL $1"
    echo "       expected: $3"
    echo "       actual:   $2"
    fail=$((fail + 1))
  fi
}

seed() {
  mkdir -p "$(dirname "$DATA")"
  printf '1|0|Alpha\n2|1|Beta\n3|0|Gamma\n' > "$DATA"
}

drive() {
  (cd "$test_root" && env -u HOME SDL_VIDEODRIVER=offscreen \
    MULLION_DRIVE="$1" MULLION_EXIT_AFTER=40 timeout 60 "$APP" >/dev/null 2>&1)
}

echo "e2e: typing into a field and pressing Add persists a task"
seed
drive "click:285,84|type:Delta|click:595,84|shot:$SHOTS/added.bmp"
check "task count after Add" "$(wc -l < "$DATA")" "4"
check "new task text" "$(tail -1 "$DATA" | cut -d'|' -f3)" "Delta"
check "new task starts undone" "$(tail -1 "$DATA" | cut -d'|' -f2)" "0"

echo "e2e: clicking a checkbox toggles and persists"
seed
drive "click:55,151|shot:$SHOTS/toggled.bmp"
check "first task toggled to done" "$(head -1 "$DATA" | cut -d'|' -f2)" "1"
check "other tasks untouched" "$(sed -n 2p "$DATA")" "2|1|Beta"

echo "e2e: Delete removes the row it belongs to"
seed
drive "click:691,197|shot:$SHOTS/deleted.bmp"
check "task count after Delete" "$(wc -l < "$DATA")" "2"
check "the right task was removed" "$(grep -c '|Beta$' "$DATA")" "0"

echo "e2e: an empty draft does not create a task"
seed
drive "click:595,84"
check "count unchanged" "$(wc -l < "$DATA")" "3"

echo "e2e: backspace edits the focused field"
seed
drive "click:285,84|type:Delta|key:8|key:8|click:595,84"
check "backspace trimmed the draft" "$(tail -1 "$DATA" | cut -d'|' -f3)" "Del"

echo "e2e: the filter toggle hides completed rows"
seed
drive "click:689,84|shot:$SHOTS/hide-done.bmp"
check "hiding done does not mutate data" "$(wc -l < "$DATA")" "3"

echo "e2e: Tab moves focus to the first control"
seed
drive "key:9|type:Typed via keyboard|click:595,84"
check "typing after Tab reached the field" "$(tail -1 "$DATA" | cut -d'|' -f3)" "Typed via keyboard"

echo "e2e: the wheel scrolls the list"
mkdir -p "$(dirname "$DATA")"
: > "$DATA"
for i in $(seq 1 40); do printf '%d|0|Task %d\n' "$i" "$i" >> "$DATA"; done
drive "shot:$SHOTS/scroll-top.bmp|wheel:-500|wheel:-500|shot:$SHOTS/scroll-down.bmp"
# The pointer starts at 0,0 which is outside the list, so the wheel is aimed at
# it first; without that the event has no scrollable ancestor to act on.
drive "click:380,300|shot:$SHOTS/aim-top.bmp|wheel:-500|wheel:-500|shot:$SHOTS/aim-down.bmp"
# ImageMagick builds with HDRI report AE as a float, so compare numerically.
diff_px=$(magick compare -metric AE "$SHOTS/aim-top.bmp" "$SHOTS/aim-down.bmp" null: 2>&1 | cut -d' ' -f1)
if awk "BEGIN { exit !(${diff_px:-0} > 1000) }"; then
  echo "  ok   wheel moved the list content ($diff_px pixels changed)"
  pass=$((pass + 1))
else
  echo "  FAIL wheel did not scroll (only ${diff_px:-0} pixels changed)"
  fail=$((fail + 1))
fi
check "scrolling does not mutate data" "$(wc -l < "$DATA")" "40"

echo
echo "e2e: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
