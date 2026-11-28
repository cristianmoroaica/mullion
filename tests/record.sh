#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Deterministic microphone recording: the native and public APIs write real
# WAV files, report levels, refuse overwrites, bound handles, and delete every
# cancelled or abandoned partial file without touching audio hardware.
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-record.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT

status=0
SDL_VIDEODRIVER=offscreen MULLION_RECORD_TEST=1 MULLION_RECORD_DIR="$dir" \
  timeout 60 ./out/record || status=1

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

echo
echo "record: files"
check "native WAV is finalized" "$(od -An -tc -N 4 "$dir/native.wav" | tr -d ' ')" "RIFF"
check "public WAV is finalized" "$(od -An -tc -N 4 "$dir/public.wav" | tr -d ' ')" "RIFF"
check "the stream is mono" "$(od -An -tu2 -j 22 -N 2 "$dir/native.wav" | xargs)" "1"
check "the stream is 48 kHz" "$(od -An -tu4 -j 24 -N 4 "$dir/native.wav" | xargs)" "48000"
check "the file is private" "$(stat -c '%a' "$dir/native.wav")" "600"
duration=$(ffprobe -v error -show_entries format=duration -of default=nw=1:nk=1 "$dir/native.wav")
check "a decoder accepts the WAV" "$(awk -v d="$duration" 'BEGIN { print (d >= 0.30 && d < 0.90) ? "yes" : "no" }')" "yes"
check "cancel removes its partial file" "$([ ! -e "$dir/cancelled.wav" ] && echo yes)" "yes"
check "discard removes a finalized take" "$([ ! -e "$dir/discarded.wav" ] && echo yes)" "yes"
check "quit removes an unclaimed finalized take" "$([ ! -e "$dir/abandoned.wav" ] && echo yes)" "yes"
check "full-table fixtures were cancelled" "$(find "$dir" -name 'many-*.wav' -print -quit)" ""
check "an invalid-device attempt created nothing" "$([ ! -e "$dir/invalid.wav" ] && echo yes)" "yes"
check "pre-init use created nothing" "$([ ! -e "$dir/before-init.wav" ] && echo yes)" "yes"

echo
echo "record: $pass passed, $fail failed"
[ "$fail" -eq 0 ] && [ "$status" -eq 0 ]
