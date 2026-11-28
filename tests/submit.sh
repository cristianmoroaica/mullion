#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Field submit, driven: Return calls a focused field's onSubmit with the state
# the app already holds, clicking into the field does not, and a field with no
# onSubmit leaves Return alone.
set -uo pipefail
cd "$(dirname "$0")/.."

APP="$(pwd)/out/submit"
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
  SDL_VIDEODRIVER=offscreen MULLION_DRIVE="$1" MULLION_EXIT_AFTER=30 \
    timeout 60 "$APP" 2>/dev/null
}

# Field 1 spans y 10..42, field 2 y 52..84.
check "clicking into the field does not submit" "$(drive "click:60,26|click:60,26")" ""
check "Return submits the typed value" "$(drive "click:60,26|type:hello|key:13")" "submit hello"
check "Return again submits the cleared draft" \
  "$(drive "click:60,26|type:one|key:13|type:two|key:13" | tr '\n' ';')" "submit one;submit two;"
check "a field without onSubmit ignores Return" "$(drive "click:60,68|type:x|key:13")" "plain x"

# A click can name its target by key instead of by coordinates.
check "click:@key reaches the keyed field" "$(drive "click:@draft|type:keyed|key:13")" "submit keyed"
check "click:@key on the second field" "$(drive "click:@plain|type:y|key:13")" "plain y"

# An action can move focus into a field: typing then lands there, at the end.
check "focusControl from a button focuses the field" \
  "$(drive "click:@reply|type:yes|key:13")" "submit re: yes"
check "focus given by an action survives a later action" \
  "$(drive "click:@plain|click:@reply|type:a|click:@reply|type:b|key:13")" "submit re: b"

echo "  submit: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
