// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Native desktop notifications. The XDG portal owns presentation and keeps a
// posted notification after this process exits; Mullion owns only transport
// and activation delivery. Privacy policy belongs to the application: omit or
// redact `body` when message previews are disabled.

import {
  ERR_PLATFORM,
  decodeUtf8,
  errorName,
  notificationActionByte,
  notificationActionTake,
  notificationPoll,
  notificationPost,
  notificationPostIcon,
  notificationRemove,
  notificationTestInvoke,
} from "./native.js";

export const LOW = 0;
export const NORMAL = 1;
export const HIGH = 2;
export const URGENT = 3;

export class NotificationOptions {
  title: string = "";
  body: string = "";
  /** LOW, NORMAL, HIGH, or URGENT. */
  priority: number = NORMAL;
  /** App-owned value returned when the notification is activated. Empty means
   *  the notification has no default action. */
  target: string = "";
  /** A PNG or JPEG file shown beside the text: the sender's photo, the app's
   *  icon. Empty, unreadable, or over 2 MiB means none. */
  icon: string = "";
}

export class NotificationAction {
  id: string;
  action: string;
  target: string;
  /** XDG activation token supplied by the desktop, when available. */
  activationToken: string;
  constructor(id: string, action: string, target: string, activationToken: string) {
    this.id = id;
    this.action = action;
    this.target = target;
    this.activationToken = activationToken;
  }
}

function result(code: number): string {
  if (code >= 0) return "";
  if (code === ERR_PLATFORM) return "the desktop notification service is unavailable";
  return errorName(code);
}

/** Post a notification, replacing any previous one with the same ID. Empty
 *  means it was queued to the session bus. The portal intentionally cannot
 *  report whether desktop policy actually presented it. */
export function postNotification(id: string, options: NotificationOptions): string {
  if (options.icon.length > 0) {
    return result(notificationPostIcon(id, options.title, options.body, options.target,
                                       options.priority, options.icon));
  }
  return result(notificationPost(id, options.title, options.body, options.target, options.priority));
}

/** Withdraw a posted notification by ID. Removing an unknown ID is harmless. */
export function removeNotification(id: string): string {
  return result(notificationRemove(id));
}

export type NotificationListener = (action: NotificationAction) => void;
const listeners: NotificationListener[] = [];

/** Subscribe to activation of non-exported notification actions. The callback
 *  runs on Mullion's render thread. The returned function unsubscribes. */
export function onNotificationAction(listener: NotificationListener): () => void {
  listeners.push(listener);
  return () => {
    for (let i = 0; i < listeners.length; i++) {
      if (listeners[i] === listener) { listeners.splice(i, 1); return; }
    }
  };
}

function actionText(which: number): string {
  const bytes: number[] = [];
  for (let pos = 0; ; pos++) {
    const value = notificationActionByte(which, pos);
    if (value === -1) break;
    if (value < 0) return "";
    bytes.push(value);
  }
  return decodeUtf8(bytes);
}

/** Called by the application loop. Returns whether a listener ran. */
export function tick(): boolean {
  let fired = false;
  for (;;) {
    const ready = notificationPoll();
    if (ready <= 0) return fired;
    const action = new NotificationAction(
      actionText(0), actionText(1), actionText(2), actionText(3),
    );
    if (notificationActionTake() < 0) return fired;
    const batch = listeners.slice(0, listeners.length);
    for (let i = 0; i < batch.length; i++) batch[i]!(action);
    fired = true;
  }
}

/** Test hook behind MULLION_NOTIFICATION_TEST. Queues the activation through
 *  the same poll/callback path as a portal signal. */
export function invokeForTest(id: string, action: string, target: string): void {
  const code = notificationTestInvoke(id, action, target);
  if (code < 0) throw new Error("mullion: notification test invoke: " + errorName(code));
}
