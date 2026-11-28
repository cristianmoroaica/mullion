// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  ERR_ARG,
  ERR_FULL,
  ERR_HANDLE,
  ERR_INIT,
  EV_TRAY,
  EV_WINDOW_CLOSE,
  init,
  pumpEvents,
  quit,
  trayCount,
  trayCreate,
  trayDestroy,
  trayEntryAdd,
  trayEntryByte,
  trayEntryChecked,
  trayEntryClick,
  trayEntryCount,
  trayEntryEnabled,
  trayEntryKind,
  trayEntryNth,
  trayEntryRemove,
  trayEntrySetChecked,
  trayEntrySetEnabled,
  trayEntrySetLabel,
  windowClosePush,
  windowCreate,
  windowDestroy,
  windowHide,
  windowShow,
  windowVisible,
} from "../../runtime/native.js";

let passed = 0;
let failed = 0;

function ok(name: string, condition: boolean, detail: string = ""): void {
  if (condition) { console.log("ok " + name); passed++; }
  else { console.log("not ok " + name + (detail.length > 0 ? " — " + detail : "")); failed++; }
}

function label(entry: number): string {
  const bytes: number[] = [];
  for (let i = 0; ; i++) {
    const value = trayEntryByte(entry, i);
    if (value < 0) break;
    bytes.push(value);
  }
  let out = "";
  for (let i = 0; i < bytes.length;) {
    const c = bytes[i++]!;
    if (c < 128) out += String.fromCharCode(c);
    else if ((c & 0xe0) === 0xc0) out += String.fromCharCode(((c & 31) << 6) | (bytes[i++]! & 63));
    else if ((c & 0xf0) === 0xe0)
      out += String.fromCharCode(((c & 15) << 12) | ((bytes[i++]! & 63) << 6) | (bytes[i++]! & 63));
    else {
      let cp = ((c & 7) << 18) | ((bytes[i++]! & 63) << 12) |
               ((bytes[i++]! & 63) << 6) | (bytes[i++]! & 63);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
    }
  }
  return out;
}

ok("create refuses use before init", trayCreate("", "before") === ERR_INIT);
init();

const trays: number[] = [];
for (let i = 0; i < 4; i++) trays.push(trayCreate("", "Tray " + String(i)));
ok("four trays fit", trays[0]! >= 0 && trays[3]! >= 0 && trayCount() === 4);
ok("tray table has fixed capacity", trayCreate("", "overflow") === ERR_FULL);

const tray = trays[0]!;
const open = trayEntryAdd(tray, 0, "Open 🚀", true, false);
const checked = trayEntryAdd(tray, 1, "Launch on login", true, true);
const separator = trayEntryAdd(tray, 2, "", true, false);
ok("button, checkbox, separator are created", open >= 0 && checked >= 0 && separator >= 0);
ok("entry kinds are exact",
   trayEntryKind(open) === 0 && trayEntryKind(checked) === 1 && trayEntryKind(separator) === 2);
ok("UTF-8 label is exact", label(open) === "Open 🚀", label(open));
ok("initial checkbox state is exact", trayEntryChecked(checked));
ok("menu preserves insertion order",
   trayEntryNth(tray, 0) === open && trayEntryNth(tray, 1) === checked && trayEntryNth(tray, 2) === separator);

trayEntrySetLabel(open, "Show Mullion");
trayEntrySetEnabled(open, false);
trayEntrySetChecked(checked, false);
ok("entry mutations round-trip",
   label(open) === "Show Mullion" && !trayEntryEnabled(open) && !trayEntryChecked(checked));

let clicked = 0;
let clickedHandle = 0;
function events(type: number, a: number, _b: number, _c: number, _d: number, _text: string): void {
  if (type === EV_TRAY) { clicked++; clickedHandle = a; }
}

trayEntryClick(open);
pumpEvents(events);
ok("disabled entry does not click", clicked === 0);
trayEntrySetEnabled(open, true);
trayEntryClick(open);
pumpEvents(events);
ok("button click is one queued event", clicked === 1 && clickedHandle === open);
trayEntryClick(checked);
pumpEvents(events);
ok("checkbox click toggles before callback",
   clicked === 2 && clickedHandle === checked && trayEntryChecked(checked));
trayEntryClick(separator);
pumpEvents(events);
ok("separator does not click", clicked === 2);

trayEntryRemove(open);
ok("removed entry handle is stale", trayEntryByte(open, 0) === ERR_HANDLE);
const replacement = trayEntryAdd(tray, 0, "Replacement", true, false);
ok("released slot gets a new generation", replacement >= 0 && replacement !== open);
ok("replacement appends after surviving entries",
   trayEntryNth(tray, 0) === checked && trayEntryNth(tray, 1) === separator &&
   trayEntryNth(tray, 2) === replacement);

for (let i = trayEntryCount(tray); i < 64; i++)
  trayEntryAdd(tray, 0, "Item " + String(i), true, false);
ok("entry table has fixed capacity", trayEntryCount(tray) === 64);
ok("sixty-fifth entry is refused", trayEntryAdd(trays[1]!, 0, "overflow", true, false) === ERR_FULL);
ok("invalid kind and separator label are refused",
   trayEntryAdd(tray, 7, "bad", true, false) === ERR_ARG &&
   trayEntryAdd(tray, 2, "not empty", true, false) === ERR_ARG);

const win = windowCreate(180, 100, "tray lifecycle", false);
ok("window starts visible", windowVisible(win));
windowHide(win);
ok("window can hide without destruction", !windowVisible(win));
windowShow(win);
ok("hidden window can show again", windowVisible(win));
let closeRequests = 0;
function closeEvents(type: number, a: number, _b: number, _c: number, _d: number, _text: string): void {
  if (type === EV_WINDOW_CLOSE && a === win) closeRequests++;
}
pumpEvents(closeEvents); // discard compositor setup events
windowClosePush(win);
pumpEvents(closeEvents);
ok("close request uses ordinary event path", closeRequests === 1);
windowDestroy(win);

trayDestroy(tray);
ok("destroy releases owned entries", trayEntryByte(checked, 0) === ERR_HANDLE && trayCount() === 3);
for (let i = 1; i < trays.length; i++) trayDestroy(trays[i]!);
ok("all trays can be released", trayCount() === 0);

quit();
ok("quit resets tray state", trayCreate("", "after quit") === ERR_INIT);

console.log("tray tests: " + String(passed) + " passed, " + String(failed) + " failed");
if (failed > 0) process.exit(1);
