// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Relative timestamps, from ISO strings and nothing else.
//
// There is no wall clock in the runtime: `nowMs` counts ticks since start, so
// it cannot say what day it is. `new Date().toISOString()` can, and the server
// dates every record the same way, so both sides are compared as text that has
// already been reduced to a number of minutes.

/** Days since 1970-01-01 for a proleptic Gregorian date. Hinnant's algorithm:
 *  shift the year to start in March so the leap day lands at the end of the
 *  cycle and every month length becomes a straight line. */
function civilDays(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;                                  // [0, 399]
  const mp = (m + 9) % 12;                                     // March = 0
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;          // [0, 365]
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function num(s: string, from: number, len: number): number {
  return parseInt(s.substring(from, from + len), 10);
}

/** An ISO 8601 instant as whole minutes since the epoch. Seconds are dropped:
 *  nothing here is displayed at finer resolution than a minute. */
export function isoMinutes(iso: string): number {
  if (iso.length < 16) return 0;
  const days = civilDays(num(iso, 0, 4), num(iso, 5, 2), num(iso, 8, 2));
  return days * 1440 + num(iso, 11, 2) * 60 + num(iso, 14, 2);
}

export function nowMinutes(): number {
  return isoMinutes(new Date().toISOString());
}

/** "38d ago". Coarse on purpose: a thread list is scanned, not read, and the
 *  difference between 38 and 39 days is never what the reader is after. */
export function ago(iso: string, now: number): string {
  const mins = now - isoMinutes(iso);
  if (mins < 1) return "now";
  if (mins < 60) return String(mins) + "m ago";
  const hours = Math.floor(mins / 60);
  if (hours < 24) return String(hours) + "h ago";
  const days = Math.floor(hours / 24);
  if (days < 365) return String(days) + "d ago";
  return String(Math.floor(days / 365)) + "y ago";
}
