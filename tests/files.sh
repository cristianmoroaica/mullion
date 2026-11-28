#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# The attachment flow end to end: a click opens a chooser, the answer comes
# back through the drive hook, and the app prints what it attached. The chooser
# itself is the desktop's and cannot be clicked headlessly, so MULLION_DIALOG_TEST
# keeps it silent and the script answers in its place, through the same
# callback and event path the platform would use.
set -uo pipefail
cd "$(dirname "$0")/.."

repo=$(pwd)
test_root=$(mktemp -d /tmp/mullion-files.XXXXXX)
trap 'rm -rf -- "$test_root"' EXIT

APP="$repo/out/attach"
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

drive() {
  (cd "$test_root" && SDL_VIDEODRIVER=offscreen MULLION_DIALOG_TEST=1 \
    MULLION_DRIVE="$1" MULLION_EXIT_AFTER=30 timeout 60 "$APP" 2>"$test_root/err")
}

# The "Attach files…" button, at the app's fixed offscreen size.
BTN="click:80,82"
first='/tmp/Ünïcødé dir/first photo.png'
second='/tmp/ドキュメント/second.jpg'
long="/tmp/$(printf 'x%.0s' $(seq 1 300))/deep file.txt"
NL=$'\n'

echo "files: a multi-selection arrives in order, unicode and whitespace intact"
out=$(drive "$BTN|pick:$first$NL$second$NL$long")
check "first path" "$(printf '%s\n' "$out" | grep '^picked: ' | sed -n 1p)" "picked: $first"
check "second path" "$(printf '%s\n' "$out" | grep '^picked: ' | sed -n 2p)" "picked: $second"
check "long path" "$(printf '%s\n' "$out" | grep '^picked: ' | sed -n 3p)" "picked: $long"
check "nothing else" "$(printf '%s\n' "$out" | grep -c '^picked: ')" "3"

echo "files: cancel is reported as none, not as an error"
out=$(drive "$BTN|pick:")
check "cancel reported" "$(printf '%s\n' "$out" | grep -c '^picker: cancelled')" "1"
check "no paths" "$(printf '%s\n' "$out" | grep -c '^picked: ')" "0"
check "no error" "$(printf '%s\n' "$out" | grep -c '^picker error')" "0"

echo "files: a chooser that cannot open is an error the app hears about"
out=$(drive "$BTN|pickfail:portal unavailable")
check "error reported" "$(printf '%s\n' "$out" | grep '^picker error')" "picker error: portal unavailable"
check "no paths" "$(printf '%s\n' "$out" | grep -c '^picked: ')" "0"

echo "files: the window keeps painting while the chooser is open"
out=$(drive "$BTN|shot:$test_root/pending.bmp|wait:20|pick:$first")
check "frame captured with the request pending" "$([ -s "$test_root/pending.bmp" ] && echo yes)" "yes"
check "answer still arrives" "$(printf '%s\n' "$out" | grep '^picked: ')" "picked: $first"

echo "files: dropped files arrive together and in order"
out=$(drive "drop:$second$NL$first$NL$long")
check "first dropped" "$(printf '%s\n' "$out" | grep '^dropped: ' | sed -n 1p)" "dropped: $second"
check "second dropped" "$(printf '%s\n' "$out" | grep '^dropped: ' | sed -n 2p)" "dropped: $first"
check "third dropped" "$(printf '%s\n' "$out" | grep '^dropped: ' | sed -n 3p)" "dropped: $long"
check "one drop event" "$(printf '%s\n' "$out" | grep -c '^drop at ')" "1"

# "Save as…" on the first attachment row, once one has been dropped.
SAVE="click:478,142"
dest='/tmp/Ünïcødé dir/Résumé copy.png'
seeded="drop:$first"

echo "files: save as returns the one approved destination"
out=$(drive "$seeded|$SAVE|pick:$dest")
check "destination reported" "$(printf '%s\n' "$out" | grep '^saved to: ')" "saved to: $dest"
check "only one" "$(printf '%s\n' "$out" | grep -c '^saved to: ')" "1"

echo "files: a cancelled save is not an error"
out=$(drive "$seeded|$SAVE|pick:")
check "cancel reported" "$(printf '%s\n' "$out" | grep -c '^save: cancelled')" "1"
check "no error" "$(printf '%s\n' "$out" | grep -c '^save error')" "0"
check "nothing saved" "$(printf '%s\n' "$out" | grep -c '^saved to: ')" "0"

echo "files: a save dialog that cannot open is reported"
out=$(drive "$seeded|$SAVE|pickfail:no portal")
check "error reported" "$(printf '%s\n' "$out" | grep '^save error')" "save error: no portal"

echo "files: a real file is copied to the approved destination"
mkdir -p "$test_root/src" "$test_root/dst"
printf 'hello attachment\n' > "$test_root/src/note.txt"
out=$(drive "drop:$test_root/src/note.txt|$SAVE|pick:$test_root/dst/copy of note.txt")
check "copy written" "$(cat "$test_root/dst/copy of note.txt" 2>/dev/null)" "hello attachment"

# "Open" and "Show in folder" on the first row. These need a file that exists:
# the runtime checks that before asking the desktop anything.
OPEN="click:284,142"
SHOW="click:374,142"
mkdir -p "$test_root/held"
held="$test_root/held/Ünï held.pdf"
printf 'pdf\n' > "$held"

echo "files: opening a held file reports success"
out=$(drive "drop:$held|$OPEN|pick:$held")
check "opened" "$(printf '%s\n' "$out" | grep '^opened: ')" "opened: $held"

echo "files: backing out of an app chooser is not an error"
out=$(drive "drop:$held|$OPEN|pick:")
check "cancel reported" "$(printf '%s\n' "$out" | grep -c '^open: cancelled')" "1"
check "no error" "$(printf '%s\n' "$out" | grep -c '^open error')" "0"

echo "files: a desktop that cannot open the file is an error"
out=$(drive "drop:$held|$OPEN|pickfail:no handler for application/pdf")
check "error reported" "$(printf '%s\n' "$out" | grep '^open error')" "open error: no handler for application/pdf"

echo "files: revealing goes through the same request"
out=$(drive "drop:$held|$SHOW|pick:$held")
check "revealed" "$(printf '%s\n' "$out" | grep '^revealed: ')" "revealed: $held"
out=$(drive "drop:$held|$SHOW|pickfail:no file manager")
check "reveal failure reported" "$(printf '%s\n' "$out" | grep '^reveal error')" "reveal error: no file manager"

echo "files: a file that is not there is refused before the desktop is asked"
out=$(drive "drop:$first|$OPEN")
check "error names the path" "$(printf '%s\n' "$out" | grep '^open error')" "open error: the file could not be opened: $first"

echo "files: a second chooser click while one is open is not lost"
out=$(drive "$BTN|$BTN|pick:$first|pick:$second")
check "both answered" "$(printf '%s\n' "$out" | grep -c '^picked: ')" "2"

echo "files: the process exits cleanly"
check "no runtime errors" "$(grep -c 'mullion:' "$test_root/err")" "0"

echo
echo "files: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
