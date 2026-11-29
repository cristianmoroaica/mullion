// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Native microphone recording. A Recorder owns one SDL capture stream and a
// new private WAV path. The render loop drains it frequently enough that audio
// buffers stay bounded, and callbacks run on that same render thread.

import {
  decodeUtf8,
  errorName,
  recordCancel,
  recordCount,
  recordDeviceCount,
  recordDeviceNameByte,
  recordDurationMs,
  recordLevelX1000,
  recordKeep,
  recordOpen,
  recordPoll,
  recordStop
} from "./native.js";
import { kick } from "./sleep.js";

export const RECORDING = 1;
export const STOPPED = 2;
export const FAILED = -1;
export const CANCELLED = -2;

function deviceName(index: number): string {
  const bytes: number[] = [];
  for (let i = 0; ; i++) {
    const b = recordDeviceNameByte(index, i);
    if (b === -1) break;
    if (b < 0) throw new Error("mullion: recording device name: " + errorName(b));
    bytes.push(b);
  }
  const name = decodeUtf8(bytes);
  return name.length > 0 ? name : "Audio input " + String(index + 1);
}

/** Refresh the current input list. `start` accepts an index in this snapshot;
 *  pass -1 to follow the system default instead. */
export function devices(): string[] {
  const count = recordDeviceCount();
  const result: string[] = [];
  for (let i = 0; i < count; i++) result.push(deviceName(i));
  return result;
}

export class Recorder {
  path: string;
  handle: number;
  status: number;
  failure: string = "";
  lastDurationMs: number = 0;
  lastLevel: number = 0;
  onLevel: (level: number, seconds: number) => void = (level: number, seconds: number) => {};
  onStopped: (path: string) => void = (path: string) => {};
  onError: (reason: string) => void = (reason: string) => {};

  constructor(path: string, handle: number) {
    this.path = path;
    this.handle = handle;
    this.status = handle > 0 ? RECORDING : FAILED;
    if (handle < 0) this.failure = errorName(handle);
  }

  state(): number { return this.status; }
  recording(): boolean { return this.status === RECORDING; }
  error(): string { return this.failure; }
  duration(): number {
    return this.handle > 0 ? recordDurationMs(this.handle) / 1000 : this.lastDurationMs / 1000;
  }
  /** Current peak normalized to 0..1. */
  level(): number { return this.handle > 0 ? recordLevelX1000(this.handle) / 1000 : this.lastLevel; }

  /** Finalize the WAV. The recorder still owns the path until `keep()` or
   *  `discard()`, so an abandoned take cannot become a forgotten plaintext
   *  file. */
  stop(): void {
    if (this.status !== RECORDING || this.handle < 0) return;
    const drained = recordPoll(this.handle);
    if (drained < 0) {
      recordCancel(this.handle);
      this.handle = -1;
      this.status = FAILED;
      this.failure = errorName(drained);
      remove(this);
      const failed = this.onError;
      failed(this.failure);
      return;
    }
    this.lastDurationMs = recordDurationMs(this.handle);
    this.lastLevel = recordLevelX1000(this.handle) / 1000;
    const rc = recordStop(this.handle);
    remove(this);
    if (rc < 0) {
      this.handle = -1;
      this.status = FAILED;
      this.failure = errorName(rc);
      const failed = this.onError;
      failed(this.failure);
    } else {
      this.status = STOPPED;
      const stopped = this.onStopped;
      stopped(this.path);
    }
  }

  /** Transfer a stopped WAV to the application and release the native slot. */
  keep(): string {
    if (this.status !== STOPPED || this.handle < 0) return "";
    const rc = recordKeep(this.handle);
    if (rc < 0) return "";
    this.handle = -1;
    return this.path;
  }

  /** Release the microphone or stopped take and remove its file. */
  discard(): void {
    if ((this.status !== RECORDING && this.status !== STOPPED) || this.handle < 0) return;
    recordCancel(this.handle);
    this.handle = -1;
    this.status = CANCELLED;
    remove(this);
  }

  cancel(): void { this.discard(); }
  dispose(): void { this.discard(); }
}

const recorders: Recorder[] = [];

function remove(recorder: Recorder): void {
  for (let i = 0; i < recorders.length; i++) {
    if (recorders[i] === recorder) { recorders.splice(i, 1); return; }
  }
}

/** Start recording to a path that does not exist. Never throws: a refused
 *  device or path is delivered through `onError` on the next loop turn. */
export function start(path: string, device: number = -1): Recorder {
  const recorder = new Recorder(path, recordOpen(path, device));
  recorders.push(recorder);
  // A refusal has no device to wake the loop; end the sleep, if start() was
  // called from a node: callback, so onError is not held to the idle floor.
  if (recorder.status === FAILED) kick();
  return recorder;
}

/** Native recorder slots still owning a device, partial file or stopped take. */
export function count(): number { return recordCount(); }
export function busy(): boolean { return recorders.length > 0; }

/** Drain audio and deliver level/error transitions on the render thread. */
export function tick(): boolean {
  let redraw = false;
  for (let i = recorders.length - 1; i >= 0; i--) {
    const recorder = recorders[i]!;
    if (recorder.status === FAILED) {
      recorders.splice(i, 1);
      const failed = recorder.onError;
      failed(recorder.failure);
      redraw = true;
      continue;
    }
    if (recorder.handle < 0) continue;
    const rc = recordPoll(recorder.handle);
    if (rc < 0) {
      recordCancel(recorder.handle);
      recorder.handle = -1;
      recorder.status = FAILED;
      recorder.failure = errorName(rc);
      recorders.splice(i, 1);
      const failed = recorder.onError;
      failed(recorder.failure);
      redraw = true;
      continue;
    }
    const duration = recordDurationMs(recorder.handle);
    const level = recordLevelX1000(recorder.handle) / 1000;
    if (duration - recorder.lastDurationMs >= 50 || level !== recorder.lastLevel) {
      recorder.lastDurationMs = duration;
      recorder.lastLevel = level;
      const changed = recorder.onLevel;
      changed(level, duration / 1000);
      redraw = true;
    }
  }
  return redraw;
}
