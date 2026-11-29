// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Replays every case in expected.ts (Node's Intl answers) through
// runtime/format.ts, compiled natively, and compares the strings exactly.

import { Locale, formatCurrency, formatDate, formatNumber } from "../../runtime/format.js";
import { EXPECTED } from "./expected.js";

let passed = 0;
let failed = 0;

function locale(s: string): Locale {
  return s === "ro-RO" ? "ro-RO" : "en-US";
}

function style(s: string): "date" | "datetime" | "monthYear" {
  return s === "date" ? "date" : s === "datetime" ? "datetime" : "monthYear";
}

// Code points in hex, so a wrong space character is visible in a failure.
function codes(s: string): string {
  const out: string[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i).toString(16));
  return out.join(" ");
}

function run(fn: string, args: string): string {
  const parts = args.split("|");
  const a = (i: number): string => parts[i] ?? "";
  const opts: { locale: Locale; minimumFractionDigits?: number; maximumFractionDigits?: number } = { locale: locale(a(0)) };
  if (fn === "number") {
    if (a(2) !== "") opts.minimumFractionDigits = Number(a(2));
    if (a(3) !== "") opts.maximumFractionDigits = Number(a(3));
    return formatNumber(Number(a(1)), opts);
  }
  if (fn === "currency") {
    if (a(3) !== "") opts.minimumFractionDigits = Number(a(3));
    if (a(4) !== "") opts.maximumFractionDigits = Number(a(4));
    return formatCurrency(Number(a(1)), a(2), opts);
  }
  const p = a(1).split(",");
  const n = (i: number): number => Number(p[i] ?? "0");
  const date = new Date(n(0), n(1), n(2), n(3), n(4), n(5));
  return formatDate(date, { locale: opts.locale, style: style(a(2)) });
}

for (const c of EXPECTED) {
  const got = run(c.fn, c.args);
  if (got === c.want) {
    passed++;
    console.log("  ok   " + c.fn + " " + c.args);
  } else {
    failed++;
    console.log("  FAIL " + c.fn + " " + c.args);
    console.log("       expected: " + c.want + " [" + codes(c.want) + "]");
    console.log("       actual:   " + got + " [" + codes(got) + "]");
  }
}

console.log("format: " + String(passed) + " passed, " + String(failed) + " failed");
