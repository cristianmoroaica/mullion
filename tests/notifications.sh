#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
set -uo pipefail
cd "$(dirname "$0")/.."

dir=$(mktemp -d /tmp/mullion-notifications.XXXXXX)
trap 'rm -rf -- "$dir"' EXIT
status=0

magick -size 48x48 xc:'#3c8cff' "$dir/icon.png"
env SDL_VIDEODRIVER=offscreen MULLION_NOTIFICATION_TEST=1 NOTIFY_ICON="$dir/icon.png" \
  timeout 60 ./out/notifications || status=1

out=$(env SDL_VIDEODRIVER=offscreen MULLION_NOTIFICATION_TEST=1 \
  MULLION_DRIVE="click:65,88|notify:chat-alex,alex|shot:$dir/action.bmp|click:170,88" \
  MULLION_EXIT_AFTER=20 timeout 60 ./out/notification-app) || status=1

test "$(printf '%s\n' "$out" | sed -n '1p')" = "posted" || status=1
test "$(printf '%s\n' "$out" | sed -n '2p')" = "activated chat-alex default alex" || status=1
test "$(printf '%s\n' "$out" | sed -n '3p')" = "raised true" || status=1
test "$(printf '%s\n' "$out" | sed -n '4p')" = "removed" || status=1
test -s "$dir/action.bmp" || status=1

if [ "$status" -eq 0 ]; then
  echo "notifications: public post, activation, raise, and remove passed"
else
  echo "notifications: public API failed"
fi
exit "$status"
