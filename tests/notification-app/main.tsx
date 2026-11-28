// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { Config, activateWindow, invalidate, run } from "../../runtime/app.js";
import {
  HIGH,
  NotificationAction,
  NotificationOptions,
  onNotificationAction,
  postNotification,
  removeNotification,
} from "../../runtime/notifications.js";

let status = "idle";

onNotificationAction((event: NotificationAction) => {
  status = event.id + " " + event.action + " " + event.target;
  console.log("activated " + status);
  console.log("raised " + String(activateWindow()));
  invalidate();
});

function post(): void {
  const notification = new NotificationOptions();
  notification.title = "Alex Morgan";
  notification.body = "A deterministic notification";
  notification.priority = HIGH;
  notification.target = "alex";
  const error = postNotification("chat-alex", notification);
  status = error.length === 0 ? "posted" : "error " + error;
  console.log(status);
  invalidate();
}

function remove(): void {
  const error = removeNotification("chat-alex");
  status = error.length === 0 ? "removed" : "error " + error;
  console.log(status);
  invalidate();
}

function render(): number {
  return (
    <box style={{ padding: 16, gap: 10, background: "#f5f6fa" }}>
      <text style={{ fontSize: 15, bold: true, color: "#222733" }}>Notifications</text>
      <text style={{ fontSize: 12, color: "#59627a" }}>{status}</text>
      <row style={{ gap: 8 }}>
        <button key="post" onClick={post}
                style={{ width: 100, height: 36, background: "#3657d6", color: "#ffffff" }}>
          Post
        </button>
        <button key="remove" onClick={remove}
                style={{ width: 100, height: 36, background: "#eef1f7", color: "#3e475b" }}>
          Remove
        </button>
      </row>
    </box>
  );
}

const cfg = new Config();
cfg.title = "Notification test";
cfg.width = 300;
cfg.height = 150;
run(cfg, render);
