#!/usr/bin/env bash
set -uo pipefail
cd "$(dirname "$0")/.."

log=$(mktemp /tmp/mullion-focus.XXXXXX)
trap 'rm -f -- "$log"' EXIT

SDL_VIDEODRIVER=offscreen \
  MULLION_DRIVE="focus|blur|focus" \
  MULLION_EXIT_AFTER=8 \
  timeout 30 ./out/focus >"$log" 2>&1

grep -q '^focus:true:window:true:app:true$' "$log"
grep -q '^focus:false:window:false:app:false$' "$log"
echo "focus: public state and callbacks passed"
