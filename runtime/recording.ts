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
  recordOpen,
  recordPoll,
  recordStop
} from "./native.js";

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

  /** Finalize the WAV. A stopped recorder keeps its path but owns no device. */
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
    this.handle = -1;
    remove(this);
    if (rc < 0) {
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

  /** Release the microphone and remove the partial recording. */
  cancel(): void {
    if (this.status !== RECORDING || this.handle < 0) return;
    recordCancel(this.handle);
    this.handle = -1;
    this.status = CANCELLED;
    remove(this);
  }

  dispose(): void { this.cancel(); }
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
  return recorder;
}

/** Active native recorder count, useful for ownership assertions. */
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
