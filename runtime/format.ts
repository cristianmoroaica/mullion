// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Numbers, money and dates for the locales scriptc's Intl does not carry.
//
// scriptc accepts Intl only for the default locale, so an app in Romanian gets
// its strings from here. Each function gives the same bytes as Node's Intl
// (ICU) for the same call: formatNumber as Intl.NumberFormat(locale, opts),
// formatCurrency as Intl.NumberFormat(locale, { style: "currency", currency,
// ...opts }), and formatDate as toLocaleDateString(locale),
// toLocaleString(locale) and toLocaleString(locale, { month: "long",
// year: "numeric" }). tests/format/ holds the cases, generated from Node.
//
// Adding a locale means adding an entry to LOCALES.

export type Locale = "ro-RO" | "en-US";

export interface DigitOptions {
  locale: Locale;
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
}

export interface DateOptions {
  locale: Locale;
  // "date": toLocaleDateString(); "datetime": toLocaleString();
  // "monthYear": { month: "long", year: "numeric" }.
  style: "date" | "datetime" | "monthYear";
}

interface LocaleData {
  decimal: string;
  group: string;
  // Digits per group; every locale here groups from four integer digits on.
  groupSize: number;
  minus: string;
  // "\u00a4" (the currency sign) stands for the currency, "#" for the
  // number; the minus sign goes in front of the whole pattern.
  currencyPattern: string;
  // Put between a currency shown as letters (a code such as RON) and a digit
  // it touches, as ICU's currency spacing does; "" when the pattern has a gap.
  currencySpacing: string;
  // Currencies the locale shows with a symbol; any other shows its code.
  symbols: { code: string; symbol: string }[];
  months: string[];
  // CLDR-style patterns: d dd M MM MMMM y H HH h mm ss a.
  datePattern: string;
  timePattern: string;
  monthYearPattern: string;
  // Joins the date and the time for "datetime".
  dateTimeSeparator: string;
  am: string;
  pm: string;
  nan: string;
  infinity: string;
}

const RO: LocaleData = {
  decimal: ",",
  group: ".",
  groupSize: 3,
  minus: "-",
  currencyPattern: "#\u00a0\u00a4",
  currencySpacing: "",
  symbols: [],
  months: ["ianuarie", "februarie", "martie", "aprilie", "mai", "iunie",
           "iulie", "august", "septembrie", "octombrie", "noiembrie", "decembrie"],
  datePattern: "dd.MM.y",
  timePattern: "HH:mm:ss",
  monthYearPattern: "MMMM y",
  dateTimeSeparator: ", ",
  am: "a.m.",
  pm: "p.m.",
  nan: "NaN",
  infinity: "\u221e",
};

const EN_US: LocaleData = {
  decimal: ".",
  group: ",",
  groupSize: 3,
  minus: "-",
  currencyPattern: "\u00a4#",
  currencySpacing: "\u00a0",
  symbols: [{ code: "USD", symbol: "$" }, { code: "EUR", symbol: "\u20ac" },
            { code: "JPY", symbol: "\u00a5" }, { code: "KRW", symbol: "\u20a9" }],
  months: ["January", "February", "March", "April", "May", "June",
           "July", "August", "September", "October", "November", "December"],
  datePattern: "M/d/y",
  // Node prints a plain space before AM/PM (ICU 72+ data says U+202F, but
  // Node and Electron emit U+0020; tests/format/expected.ts pins it).
  timePattern: "h:mm:ss a",
  monthYearPattern: "MMMM y",
  dateTimeSeparator: ", ",
  am: "AM",
  pm: "PM",
  nan: "NaN",
  infinity: "\u221e",
};

function data(locale: Locale): LocaleData {
  return locale === "ro-RO" ? RO : EN_US;
}

// ISO 4217 minor units; currencies not listed have two.
const CURRENCY_DIGITS: { code: string; digits: number }[] = [
  { code: "JPY", digits: 0 }, { code: "KRW", digits: 0 },
];

function currencyDigits(code: string): number {
  for (const c of CURRENCY_DIGITS) if (c.code === code) return c.digits;
  return 2;
}

// The decimal digits ICU starts from: the shortest string that reads back as
// the same double (what String() gives), so 1.005 is "1.005" and rounds to
// 1.01 at two digits, as Intl does. Returns the integer and fraction digits.
function shortestDigits(abs: number): { int: string; frac: string } {
  const s = String(abs);
  const e = s.indexOf("e");
  const mantissa = e < 0 ? s : s.slice(0, e);
  const exponent = e < 0 ? 0 : Number(s.slice(e + 1));
  const dot = mantissa.indexOf(".");
  const digits = dot < 0 ? mantissa : mantissa.slice(0, dot) + mantissa.slice(dot + 1);
  // Position of the decimal point within digits.
  const point = (dot < 0 ? mantissa.length : dot) + exponent;
  if (point <= 0) return { int: "0", frac: "0".repeat(-point) + digits };
  if (point >= digits.length) return { int: digits + "0".repeat(point - digits.length), frac: "" };
  return { int: digits.slice(0, point), frac: digits.slice(point) };
}

// Adds one to a string of decimal digits.
function increment(digits: string): string {
  let out = "";
  let i = digits.length - 1;
  while (i >= 0 && digits.charAt(i) === "9") {
    out = "0" + out;
    i--;
  }
  if (i < 0) return "1" + out;
  return digits.slice(0, i) + String(Number(digits.charAt(i)) + 1) + out;
}

function group(int: string, d: LocaleData): string {
  if (int.length <= d.groupSize) return int;
  let out = "";
  let end = int.length;
  while (end > d.groupSize) {
    out = d.group + int.slice(end - d.groupSize, end) + out;
    end -= d.groupSize;
  }
  return int.slice(0, end) + out;
}

// The unsigned number with its fraction rounded half away from zero to
// maxFrac digits and padded to minFrac, grouped in the locale's way.
function digitsOf(abs: number, minFrac: number, maxFrac: number, d: LocaleData): string {
  if (abs !== abs) return d.nan;
  if (abs === Infinity) return d.infinity;
  const parts = shortestDigits(abs);
  let int = parts.int;
  let frac = parts.frac;
  if (frac.length > maxFrac) {
    const up = frac.charAt(maxFrac) >= "5";
    frac = frac.slice(0, maxFrac);
    if (up) {
      const bumped = increment(int + frac);
      int = bumped.slice(0, bumped.length - maxFrac);
      frac = bumped.slice(bumped.length - maxFrac);
    }
  }
  while (frac.length > minFrac && frac.charAt(frac.length - 1) === "0") frac = frac.slice(0, -1);
  while (frac.length < minFrac) frac += "0";
  const grouped = group(int, d);
  return frac.length > 0 ? grouped + d.decimal + frac : grouped;
}

// Intl's defaults: a missing minimum is the default clamped to the maximum, a
// missing maximum the default raised to the minimum.
function fractionRange(opts: DigitOptions, defMin: number, defMax: number): { min: number; max: number } {
  const max0 = opts.maximumFractionDigits;
  const min = opts.minimumFractionDigits ?? (max0 === undefined ? defMin : Math.min(defMin, max0));
  const max = max0 ?? Math.max(min, defMax);
  if (min < 0 || max > 100 || min > max) throw new RangeError("fraction digits out of range");
  return { min, max };
}

// -0 keeps its sign, as Intl prints it ("-0", "-0,00").
function negative(value: number): boolean {
  return value < 0 || (value === 0 && 1 / value < 0);
}

export function formatNumber(value: number, opts: DigitOptions): string {
  const d = data(opts.locale);
  const r = fractionRange(opts, 0, 3);
  const body = digitsOf(Math.abs(value), r.min, r.max, d);
  return negative(value) ? d.minus + body : body;
}

function isLetter(ch: string): boolean {
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z");
}

export function formatCurrency(value: number, currency: string, opts: DigitOptions): string {
  const d = data(opts.locale);
  const digits = currencyDigits(currency);
  const r = fractionRange(opts, digits, digits);
  const body = digitsOf(Math.abs(value), r.min, r.max, d);
  let symbol = currency;
  for (const s of d.symbols) if (s.code === currency) symbol = s.symbol;
  const sym = d.currencyPattern.indexOf("\u00a4");
  const num = d.currencyPattern.indexOf("#");
  let out = "";
  if (sym < num) {
    const gap = d.currencyPattern.slice(sym + 1, num);
    const spacing = gap === "" && isLetter(symbol.charAt(symbol.length - 1)) ? d.currencySpacing : "";
    out = d.currencyPattern.slice(0, sym) + symbol + gap + spacing + body + d.currencyPattern.slice(num + 1);
  } else {
    const gap = d.currencyPattern.slice(num + 1, sym);
    const spacing = gap === "" && isLetter(symbol.charAt(0)) ? d.currencySpacing : "";
    out = d.currencyPattern.slice(0, num) + body + gap + spacing + symbol + d.currencyPattern.slice(sym + 1);
  }
  return negative(value) ? d.minus + out : out;
}

function pad2(n: number): string {
  return n < 10 ? "0" + String(n) : String(n);
}

// Expands a CLDR-style pattern for a local time.
function expand(pattern: string, date: Date, d: LocaleData): string {
  let out = "";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern.charAt(i);
    let n = 1;
    while (pattern.charAt(i + n) === ch) n++;
    const hours = date.getHours();
    if (ch === "d") out += n === 2 ? pad2(date.getDate()) : String(date.getDate());
    else if (ch === "M") {
      const m = date.getMonth();
      out += n >= 4 ? (d.months[m] ?? "") : n === 2 ? pad2(m + 1) : String(m + 1);
    } else if (ch === "y") out += String(date.getFullYear());
    else if (ch === "H") out += n === 2 ? pad2(hours) : String(hours);
    else if (ch === "h") {
      const h12 = hours % 12 === 0 ? 12 : hours % 12;
      out += n === 2 ? pad2(h12) : String(h12);
    } else if (ch === "m") out += pad2(date.getMinutes());
    else if (ch === "s") out += pad2(date.getSeconds());
    else if (ch === "a") out += hours < 12 ? d.am : d.pm;
    else out += pattern.slice(i, i + n);
    i += n;
  }
  return out;
}

export function formatDate(date: Date, opts: DateOptions): string {
  const d = data(opts.locale);
  if (opts.style === "date") return expand(d.datePattern, date, d);
  if (opts.style === "monthYear") return expand(d.monthYearPattern, date, d);
  return expand(d.datePattern, date, d) + d.dateTimeSeparator + expand(d.timePattern, date, d);
}
