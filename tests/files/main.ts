// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The chooser and drop plumbing at the native boundary: a request answered
// through the platform callback comes back as ordered events, cancel and
// failure are told apart, and paths cross the FFI whole. Runs under
// MULLION_DIALOG_TEST, so nothing is shown.
import { init, quit, windowCreate, windowDestroy, pumpEvents } from "../../runtime/native.js";
import { DIALOG_FOLDER, DIALOG_OPEN, DIALOG_SAVE, dialogOpen, dialogResolve, dropPush, openPath, openUrl } from "../../runtime/native.js";
import { writeFileSync, unlinkSync } from "node:fs";
import {
  EV_DROP_BEGIN, EV_DROP_COMPLETE, EV_DROP_FILE, EV_PICK_DONE, EV_PICK_FILE
} from "../../runtime/native.js";

let passed = 0;
let failed = 0;

function ok(name: string, cond: boolean, detail: string): void {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + "  " + detail); }
}

class Ev {
  type: number;
  a: number;
  b: number;
  c: number;
  s: string;
  constructor(type: number, a: number, b: number, c: number, s: string) {
    this.type = type; this.a = a; this.b = b; this.c = c; this.s = s;
  }
}

function drain(): Ev[] {
  const out: Ev[] = [];
  pumpEvents((t: number, a: number, b: number, c: number, d: number, s: string) => {
    out.push(new Ev(t, a, b, c, s));
  });
  return out;
}

function summary(evs: Ev[]): string {
  let s = "";
  for (let i = 0; i < evs.length; i++) {
    s += (i > 0 ? " " : "") + String(evs[i]!.type) + "/" + String(evs[i]!.b) + "/" + String(evs[i]!.c);
  }
  return s;
}

init();
const win = windowCreate(400, 300, "files", false);
drain();

// A successful multi-selection: one event per path, in order, then done.
let long = "/tmp/";
for (let i = 0; i < 300; i++) long += "ünï";
long += "/deep file.txt";
const first = "/tmp/Ünïcødé dir/first photo.png";
const second = "/tmp/ドキュメント/second.jpg";
const req = dialogOpen(win, DIALOG_OPEN, true, "Images:png;jpg|Everything:*", "/tmp");
ok("open returns a request handle", req > 0, "got " + String(req));
ok("nothing arrives before the answer", drain().length === 0, "");
ok("resolve accepts the open request", dialogResolve(req, first + "\n" + second + "\n" + long, 0) === 0, "");
let evs = drain();
ok("three paths then done", evs.length === 4 &&
   evs[0]!.type === EV_PICK_FILE && evs[1]!.type === EV_PICK_FILE && evs[2]!.type === EV_PICK_FILE &&
   evs[3]!.type === EV_PICK_DONE, summary(evs));
ok("events name the request", evs.length === 4 && evs[0]!.a === req && evs[3]!.a === req, summary(evs));
ok("paths keep their order", evs.length === 4 && evs[0]!.b === 0 && evs[1]!.b === 1 && evs[2]!.b === 2 &&
   evs[0]!.s === first && evs[1]!.s === second, evs.length === 4 ? evs[0]!.s + " | " + evs[1]!.s : "");
ok("unicode and whitespace survive", evs.length === 4 && evs[0]!.s === first && evs[1]!.s === second, "");
ok("a long path is not truncated", evs.length === 4 && evs[2]!.s === long && evs[2]!.s.length === long.length,
   evs.length === 4 ? String(evs[2]!.s.length) + " of " + String(long.length) : "");
ok("done carries the count and no error", evs.length === 4 && evs[3]!.b === 3 && evs[3]!.c === 0 && evs[3]!.s === "",
   summary(evs));
ok("a finished request is gone", dialogResolve(req, "", 0) < 0, "");

// Cancel: done with zero paths and no error. Distinct from failure below.
const req2 = dialogOpen(win, DIALOG_OPEN, false, "", "");
dialogResolve(req2, "", 0);
evs = drain();
ok("cancel is one done event", evs.length === 1 && evs[0]!.type === EV_PICK_DONE, summary(evs));
ok("cancel has no paths and no error", evs.length === 1 && evs[0]!.b === 0 && evs[0]!.c === 0 && evs[0]!.s === "",
   summary(evs));

// Failure: the platform could not ask. Negative status, reason in the text.
const req3 = dialogOpen(win, DIALOG_OPEN, false, "Text:txt", "");
dialogResolve(req3, "portal unavailable", 1);
evs = drain();
ok("failure is one done event", evs.length === 1 && evs[0]!.type === EV_PICK_DONE, summary(evs));
ok("failure carries a negative status and the reason",
   evs.length === 1 && evs[0]!.c < 0 && evs[0]!.s === "portal unavailable", summary(evs));

// Handles are generation tagged: a stale one from an earlier slot is rejected.
ok("stale request handle is rejected", dialogResolve(req2, "x", 0) < 0, "");

// Saving asks the same machinery for one destination; the suggested name
// rides in the location. Folders are a third mode. A mode SDL has no dialog
// for is refused up front.
const save = dialogOpen(win, DIALOG_SAVE, false, "Everything:*", "/tmp/somewhere/Résumé draft.pdf");
ok("save opens a request", save > 0, String(save));
dialogResolve(save, "/tmp/Ünïcødé dir/Résumé draft.pdf", 0);
evs = drain();
ok("save answers with one path then done", evs.length === 2 && evs[0]!.type === EV_PICK_FILE &&
   evs[0]!.s === "/tmp/Ünïcødé dir/Résumé draft.pdf" && evs[1]!.type === EV_PICK_DONE && evs[1]!.b === 1,
   summary(evs));
const saveCancel = dialogOpen(win, DIALOG_SAVE, false, "", "");
dialogResolve(saveCancel, "", 0);
evs = drain();
ok("save cancel is done with nothing", evs.length === 1 && evs[0]!.b === 0 && evs[0]!.c === 0, summary(evs));
const folder = dialogOpen(win, DIALOG_FOLDER, true, "", "/tmp");
ok("folder chooser opens a request", folder > 0, String(folder));
dialogResolve(folder, "/tmp/a\n/tmp/b", 0);
evs = drain();
ok("folders arrive in order", evs.length === 3 && evs[0]!.s === "/tmp/a" && evs[1]!.s === "/tmp/b" &&
   evs[2]!.b === 2, summary(evs));
ok("an unknown mode is an argument error", dialogOpen(win, 7, false, "", "") === -5, "");

// Opening and revealing use the same requests. The file must exist and be
// local: that is checked before anything is asked of the desktop.
const held = "/tmp/mullion-files-test Ünï.txt";
writeFileSync(held, "held by the app\n");
const opn = openPath(win, false, held);
ok("open takes a local file", opn > 0, String(opn));
dialogResolve(opn, held, 0);
evs = drain();
ok("open success is done with count 1", evs.length === 2 && evs[1]!.type === EV_PICK_DONE && evs[1]!.b === 1,
   summary(evs));
const rev = openPath(win, true, held);
ok("reveal takes a local file", rev > 0, String(rev));
dialogResolve(rev, "", 0);
evs = drain();
ok("backing out is done with count 0 and no error", evs.length === 1 && evs[0]!.b === 0 && evs[0]!.c === 0 &&
   evs[0]!.s === "", summary(evs));
const rev2 = openPath(win, true, held);
dialogResolve(rev2, "no file manager", 1);
evs = drain();
ok("a desktop that cannot is a failure with a reason", evs.length === 1 && evs[0]!.c < 0 &&
   evs[0]!.s === "no file manager", summary(evs));
unlinkSync(held);
ok("a missing file is refused before asking", openPath(win, false, held) === -5, "");
ok("a relative path is refused", openPath(win, false, "notes.txt") === -5, "");
ok("a URL is refused", openPath(win, false, "https://example.com/x.pdf") === -5, "");
ok("an empty path is refused", openPath(win, false, "") === -5, "");

// A web link goes to the browser through the same requests; only http and
// https links of plain characters get that far.
const web = openUrl(win, "https://example.com/a?b=c#d");
ok("a web link is a request", web > 0, String(web));
dialogResolve(web, "https://example.com/a?b=c#d", 0);
evs = drain();
ok("an opened link is done with count 1", evs.length === 2 && evs[1]!.type === EV_PICK_DONE && evs[1]!.b === 1,
   summary(evs));
const plain = openUrl(win, "HTTP://example.com/");
ok("an http link in capitals is a request", plain > 0, String(plain));
dialogResolve(plain, "", 0);
drain();
ok("a file: link is refused", openUrl(win, "file:///etc/passwd") === -5, "");
ok("another scheme is refused", openUrl(win, "javascript:alert(1)") === -5, "");
ok("a link without a host is refused", openUrl(win, "https:///etc/passwd") === -5, "");
ok("a link with a space is refused", openUrl(win, "https://example.com/a b") === -5, "");
ok("a link with a newline is refused", openUrl(win, "https://example.com/\nx") === -5, "");
ok("a link outside ASCII is refused", openUrl(win, "https://exämple.com/") === -5, "");
ok("a bare scheme is refused", openUrl(win, "https://") === -5, "");
ok("an empty link is refused", openUrl(win, "") === -5, "");

// A drop goes through the same dispatch a compositor's would.
dropPush(win, 0, "");
dropPush(win, 1, first);
dropPush(win, 1, long);
dropPush(win, 2, "");
evs = drain();
ok("drop is begin, files, complete", evs.length === 4 &&
   evs[0]!.type === EV_DROP_BEGIN && evs[1]!.type === EV_DROP_FILE && evs[2]!.type === EV_DROP_FILE &&
   evs[3]!.type === EV_DROP_COMPLETE, summary(evs));
ok("dropped paths keep order and content", evs.length === 4 && evs[1]!.s === first && evs[2]!.s === long, "");
ok("drop events name the window", evs.length === 4 && evs[1]!.a === win, summary(evs));

// Eight requests may be open at once; the ninth is refused rather than queued.
const open: number[] = [];
for (let i = 0; i < 8; i++) {
  const r = dialogOpen(win, DIALOG_OPEN, false, "", "");
  if (r > 0) open.push(r);
}
ok("eight requests may be outstanding", open.length === 8, "got " + String(open.length));
ok("a ninth is refused with FULL", dialogOpen(win, DIALOG_OPEN, false, "", "") === -3, "");
for (let i = 0; i < open.length; i++) dialogResolve(open[i]!, "", 0);
evs = drain();
ok("all eight close", evs.length === 8, String(evs.length));
ok("slots are reusable", dialogOpen(win, DIALOG_OPEN, false, "", "") > 0, "");

windowDestroy(win);
quit();

console.log("");
console.log("files: " + String(passed) + " passed, " + String(failed) + " failed");
if (failed > 0) process.exit(1);
