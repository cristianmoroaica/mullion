// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  ERR_ARG,
  ERR_FULL,
  ERR_INIT,
  init,
  notificationActionByte,
  notificationActionTake,
  notificationPoll,
  notificationPost,
  notificationPostIcon,
  notificationRemove,
  notificationTestByte,
  notificationTestCount,
  notificationTestInvoke,
  quit,
  windowCreate,
  windowDestroy,
  windowRaise,
} from "../../runtime/native.js";

let passed = 0;
let failed = 0;

function ok(name: string, condition: boolean, detail: string = ""): void {
  if (condition) { console.log("ok " + name); passed++; }
  else { console.log("not ok " + name + (detail.length > 0 ? " — " + detail : "")); failed++; }
}

function bytes(read: (pos: number) => number): string {
  const values: number[] = [];
  for (let pos = 0; ; pos++) {
    const value = read(pos);
    if (value === -1) break;
    if (value < 0) return "<error " + String(value) + ">";
    values.push(value);
  }
  let result = "";
  for (let i = 0; i < values.length; i++) {
    const b = values[i]!;
    if (b < 128) result += String.fromCharCode(b);
    else if ((b & 0xe0) === 0xc0 && i + 1 < values.length) {
      result += String.fromCharCode(((b & 31) << 6) | (values[++i]! & 63));
    } else if ((b & 0xf0) === 0xe0 && i + 2 < values.length) {
      result += String.fromCharCode(((b & 15) << 12) | ((values[++i]! & 63) << 6) | (values[++i]! & 63));
    } else if ((b & 0xf8) === 0xf0 && i + 3 < values.length) {
      let cp = ((b & 7) << 18) | ((values[++i]! & 63) << 12) |
               ((values[++i]! & 63) << 6) | (values[++i]! & 63);
      cp -= 0x10000;
      result += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023));
    }
  }
  return result;
}

function stored(index: number, which: number): string {
  return bytes((pos: number) => notificationTestByte(index, which, pos));
}

function action(which: number): string {
  return bytes((pos: number) => notificationActionByte(which, pos));
}

ok("post refuses use before init",
   notificationPost("before", "Before", "", "", 1) === ERR_INIT);
init();

ok("empty ID is rejected", notificationPost("", "Title", "", "", 1) === ERR_ARG);
ok("empty title is rejected", notificationPost("id", "", "", "", 1) === ERR_ARG);
ok("unknown priority is rejected", notificationPost("id", "Title", "", "", 7) === ERR_ARG);
let longId = "";
for (let i = 0; i < 129; i++) longId += "x";
let longTitle = "";
for (let i = 0; i < 257; i++) longTitle += "x";
let longBody = "";
for (let i = 0; i < 4097; i++) longBody += "x";
let longTarget = "";
for (let i = 0; i < 513; i++) longTarget += "x";
ok("ID bound is enforced", notificationPost(longId, "Title", "", "", 1) === ERR_ARG);
ok("title bound is enforced", notificationPost("id", longTitle, "", "", 1) === ERR_ARG);
ok("body bound is enforced", notificationPost("id", "Title", longBody, "", 1) === ERR_ARG);
ok("target bound is enforced", notificationPost("id", "Title", "", longTarget, 1) === ERR_ARG);

ok("post queues a notification",
   notificationPost("chat-alex", "Alex", "Hello from 🚀", "alex", 2) === 0);
ok("test backend owns one ID", notificationTestCount() === 1);
ok("stored ID is exact", stored(0, 0) === "chat-alex", stored(0, 0));
ok("stored title is exact", stored(0, 1) === "Alex", stored(0, 1));
ok("stored UTF-8 body is exact", stored(0, 2) === "Hello from 🚀", stored(0, 2));
ok("stored action target is exact", stored(0, 3) === "alex", stored(0, 3));
ok("stored priority is exact", notificationTestByte(0, 4, 0) === 2);
ok("a plain post carries no picture", stored(0, 5) === "", stored(0, 5));

// NOTIFY_ICON: a small PNG made by tests/notifications.sh.
const icon = process.env["NOTIFY_ICON"] ?? "";
ok("a post with a picture keeps it",
   notificationPostIcon("chat-alex", "Alex", "Photo", "alex", 2, icon) === 0 &&
   notificationTestCount() === 1 && stored(0, 5) === icon, stored(0, 5));
ok("a picture that cannot be read is left out, the rest still posted",
   notificationPostIcon("chat-alex", "Alex", "Photo", "alex", 2, icon + ".missing") === 0 &&
   stored(0, 5) === "" && stored(0, 2) === "Photo", stored(0, 5));

ok("same ID replaces in place",
   notificationPost("chat-alex", "Alex Morgan", "Updated", "alex", 1) === 0 &&
   notificationTestCount() === 1 && stored(0, 1) === "Alex Morgan" && stored(0, 2) === "Updated");

for (let i = 1; i < 16; i++)
  notificationPost("id-" + String(i), "Title", "", "", 1);
ok("test backend has a fixed capacity", notificationTestCount() === 16);
ok("seventeenth distinct ID is refused",
   notificationPost("overflow", "Title", "", "", 1) === ERR_FULL);
ok("remove releases one ID", notificationRemove("id-8") === 0 && notificationTestCount() === 15);
ok("remove of unknown ID is harmless", notificationRemove("missing") === 0 && notificationTestCount() === 15);
ok("released slot is reusable",
   notificationPost("replacement", "Title", "", "", 1) === 0 && notificationTestCount() === 16);

ok("test activation queues", notificationTestInvoke("chat-alex", "default", "alex") === 0);
ok("one activation is bounded", notificationTestInvoke("chat-alex", "default", "alex") === ERR_FULL);
ok("poll reports activation", notificationPoll() === 1);
ok("activation fields are exact",
   action(0) === "chat-alex" && action(1) === "default" && action(2) === "alex" && action(3) === "");
ok("take releases activation", notificationActionTake() === 0 && notificationPoll() === 0);
ok("double take is rejected", notificationActionTake() === ERR_ARG);

const win = windowCreate(180, 100, "notifications", false);
ok("an open window can request activation", windowRaise(win));
windowDestroy(win);
ok("stale window activation is refused", !windowRaise(win));

quit();
ok("quit releases test notifications", notificationTestCount() === ERR_INIT);

console.log("notification tests: " + String(passed) + " passed, " + String(failed) + " failed");
if (failed > 0) process.exit(1);
