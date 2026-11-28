// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// An app that lives outside the mullion checkout. The test copies this file to
// a directory with no node_modules of its own and points @@MULLION@@ at the
// checkout, so the only type environment on offer is the compiler's.
//
// app.ts and http.ts are the modules that use `process` and `node:fs`: if the
// compiler does not carry @types/node itself, these imports are what fail.

import { Config, run } from "@@MULLION@@/runtime/app.js";
import { get } from "@@MULLION@@/runtime/http.js";

let body = "";
get("http://127.0.0.1:1/", [], (r) => { body = r.body; });

function render(): number {
  return <text>{body}</text>;
}

const cfg = new Config();
run(cfg, render);
