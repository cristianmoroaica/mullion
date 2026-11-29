// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The waker: a native thread that posts into scriptc's event loop. Under the
// offscreen driver there is no display connection, so only mu_wake() can fire
// it. One wake() delivers one callback; an armed waker with nothing to report
// stays quiet; once stopped and released, the loop is free to end.

import { init, quit, wake, wakerArm, wakerRelease, wakerStart, wakerStop } from "../../runtime/native.js";

let deliveries = 0;
let armedAt = 0;

function finish(): void {
  console.log(deliveries === 1 ? "wake: no spurious delivery"
                               : "wake: " + String(deliveries - 1) + " spurious deliveries");
  wakerStop();
  wakerRelease(onWake);
  console.log("wake: stopped");
  quit();
}

function onWake(): void {
  deliveries++;
  if (deliveries !== 1) return;
  console.log("wake: delivered after " + String(Date.now() - armedAt));
  clearTimeout(giveUp);
  wakerArm();
  setTimeout(finish, 100);
}

init();
console.log("wake: mode " + String(wakerStart(onWake)));
// A live registration keeps the loop alive, so a lost delivery must not hang.
const giveUp = setTimeout(() => {
  console.log("wake: no delivery");
  wakerStop();
  wakerRelease(onWake);
  quit();
  process.exit(1);
}, 2000);
wakerArm();
armedAt = Date.now();
setTimeout(() => { wake(); }, 20);
