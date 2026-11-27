#!/usr/bin/env bash
# Builds the C shim into the static archive the FFI manifest links against.
set -euo pipefail
cd "$(dirname "$0")/.."
CFLAGS=$(pkg-config --cflags sdl3 sdl3-ttf openssl dbus-1 libwebp libwebpdemux mpv libavformat libavcodec libavutil libswscale)
clang -c native/mullion.c -o native/mullion.o $CFLAGS -O2 -Wall -Wextra
clang -c native/net.c -o native/net.o $CFLAGS -O2 -Wall -Wextra
clang -c native/http.c -o native/http.o $CFLAGS -O2 -Wall -Wextra
clang -c native/ws.c -o native/ws.o $CFLAGS -O2 -Wall -Wextra
ar rcs native/libmullion.a native/mullion.o native/net.o native/http.o native/ws.o
echo "built native/libmullion.a"
