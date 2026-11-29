#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# runtime/format.ts gives Node's Intl output byte for byte for every case in
# tests/format/expected.ts. To regenerate the cases from Node by hand:
#   node tests/format/gen.mjs > tests/format/expected.ts
# or, to compare the committed cases with the Node at hand:
#   node tests/format/gen.mjs --check
set -uo pipefail
cd "$(dirname "$0")/.."

out=$(timeout -k 2 10 ./out/format 2>&1)
code=$?
echo "$out" | grep -v '^  ok   '
line=$(echo "$out" | grep -E '^format: [0-9]+ passed, [0-9]+ failed$')
passed=$(echo "$line" | sed -n 's/^format: \([0-9]*\) passed.*/\1/p')
failed=$(echo "$line" | sed -n 's/.* \([0-9]*\) failed$/\1/p')
[ "$code" -eq 0 ] && [ -n "$passed" ] && [ "$passed" -gt 0 ] && [ "$failed" = "0" ]
