#!/usr/bin/env bash
# SPDX-License-Identifier: MPL-2.0
# Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
# terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
# distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
# A throwaway CA for the TLS tests, written into the directory given.
#
# Three server identities come out of it:
#   server   -- signed by the CA, for localhost and 127.0.0.1: the good case
#   wrongname -- signed by the same CA but for another name: proves the client
#                checks the name, not just the chain
#   rogue    -- self-signed by nobody the client trusts: proves the chain check
set -euo pipefail
dir="$1"
mkdir -p "$dir"
cd "$dir"

q() { "$@" >/dev/null 2>&1; }

q openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 \
  -keyout ca.key -out ca.crt -subj "/CN=mullion test CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign"

leaf() {   # name, subject alt names
  q openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$1.key" -out "$1.csr" -subj "/CN=$1"
  printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n' "$2" > "$1.ext"
  q openssl x509 -req -in "$1.csr" -CA ca.crt -CAkey ca.key -CAcreateserial \
    -days 2 -out "$1.crt" -extfile "$1.ext"
}
leaf server "DNS:localhost,IP:127.0.0.1"
leaf wrongname "DNS:elsewhere.invalid"

q openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 2 \
  -keyout rogue.key -out rogue.crt -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
