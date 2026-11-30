#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# Builds an app from outside the checkout, in a directory with no node_modules.
# The compiler must carry the type environment its own runtime needs; an app
# elsewhere should not have to install @types/node to make `process` resolve
# inside runtime/app.ts. Nor should the module kind of the package around it
# matter.
set -uo pipefail
cd "$(dirname "$0")/.."
repo=$(pwd)

work=$(mktemp -d /tmp/mullion-external.XXXX)
mkdir -p "$work/app"
# The app sits in a CommonJS package, as an Electron app being ported does.
echo '{ "name": "host", "type": "commonjs" }' > "$work/package.json"
# A relative specifier, as a sibling repository would write it.
rel=$(realpath --relative-to="$work/app" "$repo")
sed "s#@@MULLION@@#$rel#g" tests/external/main.tsx > "$work/app/main.tsx"
cp tests/external/helper.ts "$work/app/helper.ts"

if (cd "$work" && node "$repo/compiler/dist/cli.js" build app/main.tsx -o out/app >"$work/build.log" 2>&1); then
  echo "  ok   external app builds without its own @types/node, inside a CommonJS package, importing a .ts module by name"
  rm -rf "$work"
  exit 0
fi

echo "  FAIL external app did not build"
sed 's/\x1b\[[0-9;]*m//g' "$work/build.log" | grep -E 'error TS|mullion:' | head -12 | sed 's/^/       /'
rm -rf "$work"
exit 1
