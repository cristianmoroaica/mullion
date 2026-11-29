#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Fails loudly if the scriptc in use drops FFI calls in initializer position.
set -uo pipefail
cd "$(dirname "$0")/.."

SCRIPTC="${MULLION_SCRIPTC:-node_modules/.bin/scriptc}"
out=$(mktemp -u /tmp/mullion-probe.XXXX)

if ! scripts/run-scriptc.sh "$SCRIPTC" build tests/toolchain/probe.ts \
    --ffi tests/toolchain/probe-ffi.json -o "$out" >/dev/null 2>&1; then
  echo "  FAIL probe did not build"
  exit 1
fi

result=$(SDL_VIDEODRIVER=offscreen "$out" 2>&1)
rm -f "$out"

if [ "$result" = "probe: ok" ]; then
  echo "  ok   toolchain lowers FFI calls in initializer position"
  exit 0
fi

echo "  FAIL toolchain drops FFI calls in initializer position"
echo "       got: $result"
echo "       scriptc 0.0.35 has this defect; 0.4.17 does not."
exit 1
