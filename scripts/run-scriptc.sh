#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# scriptc writes shared intermediate files under the caller's working tree.
# Serialize invocations so parallel agents cannot link one entry point with
# another build's intermediates.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p out
exec flock out/.scriptc.lock node "$@"
