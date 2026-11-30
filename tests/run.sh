#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# The whole suite: toolchain guard, native unit tests, end-to-end interaction.
set -uo pipefail
cd "$(dirname "$0")/.."
mkdir -p out
exec 9>out/.pipeline.lock
flock 9
status=0

echo "toolchain"
./tests/toolchain.sh || status=1

echo
echo "external app"
./tests/external.sh || status=1

echo
echo "unit"
if SDL_VIDEODRIVER=offscreen ./out/unit; then :; else status=1; fi

echo
echo "wake"
./tests/wake.sh || status=1

echo
echo "loop"
./tests/loop.sh || status=1

echo
echo "capabilities"
if SDL_VIDEODRIVER=offscreen MULLION_TEST_PNG="${MULLION_TEST_PNG:-tests/caps/fixture.png}" ./out/caps; then :; else status=1; fi

echo
echo "files"
if SDL_VIDEODRIVER=offscreen MULLION_DIALOG_TEST=1 ./out/files; then :; else status=1; fi
./tests/files.sh || status=1

echo
echo "images"
./tests/images.sh || status=1

echo
echo "format"
./tests/format.sh || status=1

echo
echo "emoji"
./tests/emoji.sh || status=1

echo
echo "focus"
bash tests/focus.sh || status=1

echo
echo "placeholder"
bash tests/placeholder.sh || status=1

echo
echo "submit"
bash tests/submit.sh || status=1

echo "textarea"
bash tests/textarea.sh || status=1

echo
echo "follow"
bash tests/follow.sh || status=1

echo
echo "heap"
./tests/heap.sh || status=1

echo
echo "popover"
bash tests/popover.sh || status=1

echo
echo "modal"
bash tests/modal.sh || status=1

echo
echo "richtext"
bash tests/richtext.sh || status=1
echo "paste"
bash tests/paste.sh || status=1
echo "quiet"
bash tests/quiet.sh || status=1
echo "anchor"
bash tests/anchor.sh || status=1

echo
echo "reclip"
bash tests/reclip.sh || status=1

echo
echo "rounded"
bash tests/rounded.sh || status=1

echo
echo "canvas"
bash tests/canvas.sh || status=1

echo
echo "window"
bash tests/window.sh || status=1

echo
echo "minheight"
bash tests/minheight.sh || status=1

echo
echo "disabled"
bash tests/disabled.sh || status=1

echo
echo "ellipsis"
bash tests/ellipsis.sh || status=1

echo
echo "media"
./tests/media.sh || status=1

echo
echo "recording"
./tests/record.sh || status=1

echo
echo "notifications"
./tests/notifications.sh || status=1

echo
echo "tray"
./tests/tray.sh || status=1

echo
./tests/net.sh || status=1

echo
./tests/e2e.sh || status=1

echo
./tests/showcase.sh || status=1

echo
[ $status -eq 0 ] && echo "ALL TESTS PASSED" || echo "SUITE FAILED"
exit $status
