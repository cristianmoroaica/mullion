#!/usr/bin/env bash
# Fails loudly if the scriptc in use drops FFI calls in initializer position.
set -uo pipefail
cd "$(dirname "$0")/.."

SCRIPTC="${MULLION_SCRIPTC:-../scriptc-fork/packages/cli/dist/bootstrap.js}"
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
echo "       This scriptc needs the fix from fix/ffi-bound-ambient-trap:"
echo "       manifest-bound ambients must not be claimed by the"
echo "       ambient-undefined trap lowering."
exit 1
