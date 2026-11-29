#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Builds the C shim into the static archive the FFI manifest links against.
set -euo pipefail
cd "$(dirname "$0")/.."
CFLAGS=$(pkg-config --cflags sdl3 sdl3-ttf openssl dbus-1 libwebp libwebpdemux mpv libavformat libavcodec libavutil libswscale)
clang -c native/mullion.c -o native/mullion.o $CFLAGS -O2 -Wall -Wextra
clang -c native/net.c -o native/net.o $CFLAGS -O2 -Wall -Wextra
clang -c native/http.c -o native/http.o $CFLAGS -O2 -Wall -Wextra
clang -c native/ws.c -o native/ws.o $CFLAGS -O2 -Wall -Wextra
clang -c native/wake.c -o native/wake.o $CFLAGS -O2 -Wall -Wextra
# ar only adds and replaces members; start fresh so a removed object cannot linger.
rm -f native/libmullion.a
ar rcs native/libmullion.a native/mullion.o native/net.o native/http.o native/ws.o native/wake.o
echo "built native/libmullion.a"
