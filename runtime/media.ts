// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Local audio and video playback. A `Player` owns one open file: it reports
// what the file is once that is known, plays, pauses and seeks it, says where
// the clock stands, and tells the app when the end or a failure arrives. The
// picture, if there is one, is drawn by a `<video player={p}>` element; an
// audio-only player needs no element at all.
//
// Everything runs through the shim's libmpv player, so the codecs are the
// platform's and audio reaches whatever the desktop's sound stack is. Under
// MULLION_MEDIA_TEST audio goes to a null device with the clock still running,
// which is how the tests play real files on a machine with no sound card.

import {
  MEDIA_ENDED, MEDIA_FAILED, MEDIA_LOADING, MEDIA_PAUSED, MEDIA_PLAYING,
  errorName, mediaClose, mediaDurationMs, mediaError, mediaHeight, mediaOpen, mediaPause,
  mediaListen, mediaLoop, mediaPlay, mediaPoll, mediaPreview, mediaProbe, mediaRateX1000, mediaSeek, mediaSeeking, mediaSetRate,
  mediaFrames, mediaState, mediaStill, mediaTimeMs, mediaWaveformCount, mediaWaveformError,
  mediaWaveformPeakX1000, mediaWaveformStart, mediaWaveformState, mediaWidth
} from "./native.js";

/** The file's streams are not known yet. */
export const LOADING = MEDIA_LOADING;
/** Ready and standing still; the state a file opens into. */
export const PAUSED = MEDIA_PAUSED;
export const PLAYING = MEDIA_PLAYING;
/** Reached the end and holding the last frame. `play()` starts over. */
export const ENDED = MEDIA_ENDED;
/** Could not be opened or broke while playing; `error()` says why. */
export const FAILED = MEDIA_FAILED;
/** Disposed. Nothing else is ever reported. */
export const CLOSED = 4;
export const WAVEFORM_NONE = 0;
export const WAVEFORM_LOADING = 1;
export const WAVEFORM_READY = 2;
export const WAVEFORM_FAILED = -1;

export class Player {
  path: string;
  /** Native handle, once the window exists to open into; -1 before and after. */
  handle: number = -1;
  /** Called once, when the streams are known and `duration()` and the size
   *  are meaningful. */
  onReady: () => void = () => {};
  /** Called once, when the first frame of a picture has been drawn. Never
   *  called for audio. */
  onFrame: () => void = () => {};
  /** Called each time playback reaches the end. */
  onEnded: () => void = () => {};
  /** Called once if the file cannot be played, with the reason. */
  onError: (reason: string) => void = (reason: string) => {};
  /** Called once when requested waveform peaks are ready. */
  onWaveform: (peaks: number[]) => void = (peaks: number[]) => {};
  /** Called once if independent waveform analysis fails. Playback can remain usable. */
  onWaveformError: (reason: string) => void = (reason: string) => {};

  // Bookkeeping for tick(): the last state reported, the clock as of the last
  // redraw, and whether a play was asked for before the file could be opened.
  last: number = LOADING;
  lastTimeMs: number = 0;
  wantPlay: boolean = false;
  wantedRate: number = 1;
  wantedWaveBins: number = 0;
  lastWaveState: number = WAVEFORM_NONE;
  waveFailure: string = "";
  failure: string = "";
  closed: boolean = false;
  /** Opened by `probe` or `preview`: never heard. */
  silent: boolean = false;
  /** Opened by `preview`: silent, but with its picture. */
  picture: boolean = false;
  /** Opened by `loop`: silent, playing, and starting over at its end. */
  looping: boolean = false;
  /** Opened by `listen`: its sound, never its picture. */
  soundOnly: boolean = false;
  sawFrame: boolean = false;

  constructor(path: string) { this.path = path; }

  state(): number {
    if (this.closed) return CLOSED;
    if (this.failure.length > 0) return FAILED;
    if (this.handle < 0) return LOADING;
    return mediaState(this.handle);
  }
  /** Streams known: paused, playing or ended. */
  ready(): boolean { const s = this.state(); return s === PAUSED || s === PLAYING || s === ENDED; }
  playing(): boolean { return this.state() === PLAYING; }
  ended(): boolean { return this.state() === ENDED; }
  /** Why the player failed; empty while it has not. */
  error(): string {
    if (this.failure.length > 0) return this.failure;
    if (this.handle > 0 && mediaState(this.handle) === FAILED) return mediaError(this.handle);
    return "";
  }
  /** Seconds; 0 until ready, and for streams that do not say. */
  duration(): number { return this.handle > 0 ? mediaDurationMs(this.handle) / 1000 : 0; }
  currentTime(): number { return this.handle > 0 ? mediaTimeMs(this.handle) / 1000 : 0; }
  /** Playback rate. The supported range is 0.25x through 4x. */
  rate(): number { return this.handle > 0 ? mediaRateX1000(this.handle) / 1000 : this.wantedRate; }
  /** Frame size in pixels; 0 by 0 for audio, and until ready. */
  width(): number { return this.handle > 0 ? mediaWidth(this.handle) : 0; }
  height(): number { return this.handle > 0 ? mediaHeight(this.handle) : 0; }
  hasVideo(): boolean { return this.width() > 0; }
  /** The frame showing, as a native image handle no larger than `maxSide` on
   *  its longer side; negative before the first frame. The image is the
   *  caller's and outlives the player: hand it to `keepImage` (elements) to
   *  show it with `<image>`. */
  still(maxSide: number): number {
    return this.handle > 0 ? mediaStill(this.handle, maxSide) : -1;
  }
  /** A seek is still landing: `currentTime()` already reads the target while
   *  the picture may still show where playback was. */
  seeking(): boolean { return this.handle > 0 && mediaSeeking(this.handle); }

  /** Start one bounded asynchronous peak analysis. The count is fixed for the
   *  player and must be between 8 and 256. No decoded PCM is retained. */
  requestWaveform(bins: number = 64): void {
    if (this.closed || this.failure.length > 0 || bins < 8 || bins > 256) return;
    if (this.wantedWaveBins !== 0 && this.wantedWaveBins !== bins) return;
    this.wantedWaveBins = bins;
    if (this.handle > 0) {
      const rc = mediaWaveformStart(this.handle, bins);
      if (rc < 0) this.waveFailure = errorName(rc);
    }
  }
  /** 0 not requested, 1 analyzing, 2 ready, -1 failed. */
  waveformState(): number {
    if (this.waveFailure.length > 0) return WAVEFORM_FAILED;
    if (this.wantedWaveBins === 0) return WAVEFORM_NONE;
    if (this.handle < 0) return WAVEFORM_LOADING;
    return mediaWaveformState(this.handle);
  }
  /** Normalized 0..1 peaks; empty until analysis is ready. */
  waveform(): number[] {
    if (this.handle < 0 || mediaWaveformState(this.handle) !== WAVEFORM_READY) return [];
    const count = mediaWaveformCount(this.handle);
    const peaks: number[] = [];
    for (let i = 0; i < count; i++) peaks.push(mediaWaveformPeakX1000(this.handle, i) / 1000);
    return peaks;
  }
  waveformError(): string {
    if (this.waveFailure.length > 0) return this.waveFailure;
    if (this.handle > 0 && mediaWaveformState(this.handle) === WAVEFORM_FAILED)
      return mediaWaveformError(this.handle);
    return "";
  }

  /** Start, or resume; from the end, start over. Before the file is open the
   *  request is kept and honoured as soon as it is. */
  play(): void {
    if (this.closed || this.failure.length > 0) return;
    if (this.handle < 0) { this.wantPlay = true; return; }
    mediaPlay(this.handle);
  }
  pause(): void {
    this.wantPlay = false;
    if (this.handle > 0) mediaPause(this.handle);
  }
  /** Change playback rate. Values outside 0.25x through 4x are ignored. */
  setRate(rate: number): void {
    if (this.closed || this.failure.length > 0 || rate < 0.25 || rate > 4) return;
    this.wantedRate = rate;
    if (this.handle > 0) mediaSetRate(this.handle, Math.round(rate * 1000));
  }
  /** Absolute, in seconds, clamped to the file. Ignored until ready. */
  seek(seconds: number): void {
    if (this.handle > 0 && this.ready()) mediaSeek(this.handle, Math.round(seconds * 1000));
  }
  /** Stop and release the decoder, its buffers and the frame texture. A
   *  disposed player reports CLOSED and does nothing further. */
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.handle > 0) mediaClose(this.handle);
    this.handle = -1;
    for (let i = 0; i < players.length; i++) {
      if (players[i] === this) { players.splice(i, 1); break; }
    }
  }
}

const players: Player[] = [];
let mediaWindow = 0;

/** The window players open into. Frames are textures, which belong to a
 *  renderer; the first window is where every player draws. */
export function useMediaWindow(win: number): void {
  if (mediaWindow === 0) mediaWindow = win;
}

function tryOpen(p: Player): void {
  const h = p.soundOnly ? mediaListen(mediaWindow, p.path) :
    p.looping ? mediaLoop(mediaWindow, p.path) :
    p.picture ? mediaPreview(mediaWindow, p.path) :
    p.silent ? mediaProbe(mediaWindow, p.path) : mediaOpen(mediaWindow, p.path);
  if (h > 0) {
    p.handle = h;
    if (p.wantedRate !== 1) mediaSetRate(h, Math.round(p.wantedRate * 1000));
    if (p.wantedWaveBins !== 0) {
      const rc = mediaWaveformStart(h, p.wantedWaveBins);
      if (rc < 0) p.waveFailure = errorName(rc);
    }
    if (p.wantPlay) { p.wantPlay = false; mediaPlay(h); }
  } else {
    p.failure = errorName(h);
    if (p.wantedWaveBins !== 0) p.waveFailure = p.failure;
  }
}

/** Open `path` for playback, paused. Never throws: a file that cannot be
 *  played reports FAILED and calls `onError`, so one bad attachment is a
 *  message with a note on it rather than a crash. */
export function open(path: string): Player {
  const p = new Player(path);
  players.push(p);
  if (mediaWindow > 0) tryOpen(p);
  return p;
}

/** Open `path` to hear it: a player like `open`'s, paused, whose picture,
 *  if the file has one, is never decoded. For listening to a video where
 *  nothing would draw it. */
export function listen(path: string): Player {
  const p = new Player(path);
  p.soundOnly = true;
  players.push(p);
  if (mediaWindow > 0) tryOpen(p);
  return p;
}

/** Open `path` only to measure it: `duration()` once ready and, on request,
 *  the waveform. A probe never reaches the sound device and decodes no
 *  picture, so a list of recordings can show their shape before any of them
 *  is played. Dispose it when the numbers are in. */
export function probe(path: string): Player {
  const p = new Player(path);
  p.silent = true;
  players.push(p);
  if (mediaWindow > 0) tryOpen(p);
  return p;
}

/** Open `path` only to look at it: paused on its opening frame, with no
 *  sound decoded and nothing reaching the sound device. `onFrame` says when
 *  `still()` can be taken; dispose the player after that. */
export function preview(path: string): Player {
  const p = new Player(path);
  p.silent = true;
  p.picture = true;
  players.push(p);
  if (mediaWindow > 0) tryOpen(p);
  return p;
}

/** Open `path` to show it the way a GIF is shown: playing as soon as it is
 *  open, with no sound, and starting over at its end until it is disposed.
 *  `<video src>` keeps one of these for as long as it is drawn. */
export function loop(path: string): Player {
  const p = new Player(path);
  p.silent = true;
  p.picture = true;
  p.looping = true;
  players.push(p);
  if (mediaWindow > 0) tryOpen(p);
  return p;
}

/** Live players, for the app's own bookkeeping and for leak checks. */
export function count(): number { return players.length; }

/** Serve every player: open the ones that waited for a window, take frames
 *  and news from the decoder, and deliver transitions to the app. Returns
 *  whether the screen should be redrawn. Runs on the render thread, between
 *  events and paint, so what a callback sets is what the next frame shows. */
export function tick(): boolean {
  let redraw = false;
  for (let i = 0; i < players.length; i++) {
    const p = players[i]!;
    if (p.handle < 0 && p.failure.length === 0 && mediaWindow > 0) tryOpen(p);
    if (p.handle > 0 && mediaPoll(p.handle)) redraw = true;
    const s = p.state();
    if (s !== p.last) {
      const was = p.last;
      p.last = s;
      redraw = true;
      // Function-valued fields are copied before invocation: ScriptC supports
      // indirect calls through locals, while a property-call expression is
      // intentionally not part of its method dispatch surface.
      const ready = p.onReady;
      const ended = p.onEnded;
      const failed = p.onError;
      if (was === LOADING && (s === PAUSED || s === PLAYING || s === ENDED) && ready !== null) ready();
      if (s === ENDED && ended !== null) ended();
      if (s === FAILED && failed !== null) failed(p.error());
    }
    if (!p.sawFrame && p.handle > 0 && mediaFrames(p.handle) > 0) {
      p.sawFrame = true;
      redraw = true;
      const frame = p.onFrame;
      if (frame !== null) frame();
      // The callback may have disposed the player, which removes it from the
      // list: the one now at this index has not been served yet.
      if (p.closed) { i--; continue; }
    }
    const waveState = p.waveformState();
    if (waveState !== p.lastWaveState) {
      p.lastWaveState = waveState;
      redraw = true;
      const ready = p.onWaveform;
      const failed = p.onWaveformError;
      if (waveState === WAVEFORM_READY && ready !== null) ready(p.waveform());
      if (waveState === WAVEFORM_FAILED && failed !== null) failed(p.waveformError());
    }
    // A progress bar has nothing else to wake it while audio plays, so the
    // clock itself is a reason to redraw, ten times a second.
    if (s === PLAYING) {
      const t = mediaTimeMs(p.handle);
      const d = t > p.lastTimeMs ? t - p.lastTimeMs : p.lastTimeMs - t;
      if (d >= 100) { p.lastTimeMs = t; redraw = true; }
    }
  }
  return redraw;
}
