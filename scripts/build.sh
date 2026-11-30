#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Builds everything: the C shim, the TSX compiler, and every app.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p out

# The built executables and native archive are shared workspace artifacts. A
# second agent may request a build, but it must not rewrite them midway through
# this one (or while tests hold the same lock).
exec 9>out/.pipeline.lock
flock 9

bash scripts/build-native.sh
node_modules/.bin/tsc -p compiler/tsconfig.json
echo "built compiler/dist"

SCRIPTC="${MULLION_SCRIPTC:-node_modules/.bin/scriptc}"
RUN_SCRIPTC="$PWD/scripts/run-scriptc.sh"

node compiler/dist/cli.js build apps/tasks/main.tsx -o out/tasks
node compiler/dist/cli.js build apps/showcase/main.tsx -o out/showcase
node compiler/dist/cli.js build apps/glass/main.tsx -o out/glass
"$RUN_SCRIPTC" "$SCRIPTC" build apps/demo/main.ts --ffi runtime/ffi.json -o out/demo >/dev/null
"$RUN_SCRIPTC" "$SCRIPTC" build tests/unit/main.ts --ffi runtime/ffi.json -o out/unit >/dev/null
"$RUN_SCRIPTC" "$SCRIPTC" build tests/wake/main.ts --ffi runtime/ffi.json -o out/wake >/dev/null
"$RUN_SCRIPTC" "$SCRIPTC" build tests/caps/main.ts --ffi runtime/ffi.json -o out/caps >/dev/null
"$RUN_SCRIPTC" "$SCRIPTC" build tests/net/main.ts --ffi runtime/ffi.json -o out/net >/dev/null
"$RUN_SCRIPTC" "$SCRIPTC" build tests/files/main.ts --ffi runtime/ffi.json -o out/files >/dev/null
"$RUN_SCRIPTC" "$SCRIPTC" build tests/images/main.ts --ffi runtime/ffi.json -o out/images >/dev/null
"$RUN_SCRIPTC" "$SCRIPTC" build tests/format/main.ts -o out/format >/dev/null
node compiler/dist/cli.js build apps/t3/main.tsx -o out/t3
node compiler/dist/cli.js build apps/attach/main.tsx -o out/attach
node compiler/dist/cli.js build tests/emoji/main.tsx -o out/emoji
node compiler/dist/cli.js build tests/focus/main.tsx -o out/focus
node compiler/dist/cli.js build tests/placeholder/main.tsx -o out/placeholder
node compiler/dist/cli.js build tests/submit/main.tsx -o out/submit
node compiler/dist/cli.js build tests/textarea/main.tsx -o out/textarea
node compiler/dist/cli.js build tests/follow/main.tsx -o out/follow
node compiler/dist/cli.js build tests/heap/main.tsx -o out/heap
node compiler/dist/cli.js build tests/popover/main.tsx -o out/popover
node compiler/dist/cli.js build tests/modal/main.tsx -o out/modal
node compiler/dist/cli.js build tests/richtext/main.tsx -o out/richtext
node compiler/dist/cli.js build tests/paste/main.tsx -o out/paste
node compiler/dist/cli.js build tests/quiet/main.tsx -o out/quiet
node compiler/dist/cli.js build tests/anchor/main.tsx -o out/anchor
node compiler/dist/cli.js build tests/reclip/main.tsx -o out/reclip
node compiler/dist/cli.js build tests/rounded/main.tsx -o out/rounded
node compiler/dist/cli.js build tests/canvas/main.tsx -o out/canvas
node compiler/dist/cli.js build tests/window/main.tsx -o out/window
node compiler/dist/cli.js build tests/minheight/main.tsx -o out/minheight
node compiler/dist/cli.js build tests/disabled/main.tsx -o out/disabled
node compiler/dist/cli.js build tests/ellipsis/main.tsx -o out/ellipsis
node compiler/dist/cli.js build tests/loop/main.tsx -o out/loop
node compiler/dist/cli.js build apps/messages/main.tsx -o out/messages
"$RUN_SCRIPTC" "$SCRIPTC" build tests/media/main.ts --ffi runtime/ffi.json -o out/media >/dev/null
"$RUN_SCRIPTC" "$SCRIPTC" build tests/record/main.ts --ffi runtime/ffi.json -o out/record >/dev/null
"$RUN_SCRIPTC" "$SCRIPTC" build tests/notifications/main.ts --ffi runtime/ffi.json -o out/notifications >/dev/null
node compiler/dist/cli.js build tests/notification-app/main.tsx -o out/notification-app
"$RUN_SCRIPTC" "$SCRIPTC" build tests/tray/main.ts --ffi runtime/ffi.json -o out/tray >/dev/null
node compiler/dist/cli.js build tests/tray-app/main.tsx -o out/tray-app
node compiler/dist/cli.js build apps/player/main.tsx -o out/player
"$RUN_SCRIPTC" "$SCRIPTC" build tests/net/wsmain.ts --ffi runtime/ffi.json -o out/ws >/dev/null
clang bench/floor.c -o out/floor $(pkg-config --cflags --libs sdl3) -O2
clang bench/floor-busy.c -o out/floor-busy $(pkg-config --cflags --libs sdl3) -O2

ls -la out/tasks out/showcase out/demo out/unit out/wake out/caps out/net out/ws out/files out/images out/format out/attach out/emoji out/focus out/placeholder out/submit out/textarea out/follow out/heap out/popover out/modal out/richtext out/paste out/quiet out/anchor out/reclip out/rounded out/canvas out/window out/minheight out/disabled out/ellipsis out/loop out/messages out/media out/record out/notifications out/notification-app out/tray out/tray-app out/player
