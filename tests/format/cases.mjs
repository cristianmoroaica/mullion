// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The inputs runtime/format.ts is checked on. gen.mjs runs each through Node's
// Intl and writes the answers to expected.ts; main.ts replays them natively.

export const LOCALES = ["ro-RO", "en-US"];

export const VALUES = [0, -0, 0.5, 1.005, 2.675, 999.999, 1234.5, -1234.5, 1234567.891, -0.004, 1e9];

// [minimumFractionDigits, maximumFractionDigits]; null leaves the option out.
export const NUMBER_OPTIONS = [[null, null], [2, 2], [null, 0], [1, 3]];

export const CURRENCIES = ["RON", "EUR", "USD"];
export const CURRENCY_OPTIONS = [[null, null], [null, 2]];

// new Date(year, monthIndex, day, hours, minutes, seconds), local time.
export const DATES = [
  [2026, 0, 5, 9, 3, 7],
  [2026, 10, 29, 14, 5, 0],
  [2026, 11, 31, 23, 59, 59],
  [2026, 6, 1, 0, 0, 0],
];

export const DATE_STYLES = ["date", "datetime", "monthYear"];
