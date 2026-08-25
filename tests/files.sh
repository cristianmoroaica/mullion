#!/usr/bin/env bash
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

echo "files: a second chooser click while one is open is not lost"
out=$(drive "$BTN|$BTN|pick:$first|pick:$second")
check "both answered" "$(printf '%s\n' "$out" | grep -c '^picked: ')" "2"

echo "files: the process exits cleanly"
check "no runtime errors" "$(grep -c 'mullion:' "$test_root/err")" "0"

echo
echo "files: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
