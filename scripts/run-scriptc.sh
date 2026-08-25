#!/usr/bin/env bash
# scriptc writes shared intermediate files under the caller's working tree.
# Serialize invocations so parallel agents cannot link one entry point with
# another build's intermediates.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p out
exec flock out/.scriptc.lock node "$@"
