// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Playback at the native boundary, against files tests/media.sh generates in
// MULLION_MEDIA_DIR: a video loads with its size and length, seeks land on the
// frame asked for, the end is reported and sticks, a replay starts over, audio
// plays with no picture, bad files fail with a reason and without taking the
// process down, and closing gives everything back. Under MULLION_MEDIA_TEST,
// so no sound card is needed. Frame captures go to the same directory for the
// script to check the colours.
import {
  init, quit, windowCreate, windowDestroy, clear, capture, nowMs, pumpEvents,
  imageClose, imageCount, imageDraw, imageHeight, imageWidth, mediaPreview, mediaStill
} from "../../runtime/native.js";
import { readFileSync } from "node:fs";
import {
  ERR_ARG, ERR_FULL, ERR_HANDLE, MEDIA_ENDED, MEDIA_FAILED, MEDIA_PAUSED, MEDIA_PLAYING,
  mediaClose, mediaCount, mediaDraw, mediaDurationMs, mediaError, mediaFrames, mediaHeight, mediaOpen,
  mediaListen, mediaLoop, mediaProbe, mediaPause, mediaPlay, mediaPoll, mediaRateX1000, mediaSeek, mediaSeeking, mediaSetRate,
  mediaState, mediaTimeMs, mediaWaveformCount, mediaWaveformError,
  mediaWaveformPeakX1000, mediaWaveformStart, mediaWaveformState, mediaWidth
} from "../../runtime/native.js";

let passed = 0;
let failed = 0;

function ok(name: string, cond: boolean, detail: string): void {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + "  " + detail); }
}

const dir = process.env["MULLION_MEDIA_DIR"];
if (dir === undefined || dir.length === 0) {
  console.log("media: MULLION_MEDIA_DIR is not set");
  process.exit(1);
}
const at = (name: string): string => dir + "/" + name;

function noop(t: number, a: number, b: number, c: number, d: number, s: string): void {}

/** Poll `m` until `cond` holds or `ms` pass. */
function until(m: number, cond: () => boolean, ms: number): boolean {
  const deadline = nowMs() + ms;
  while (nowMs() < deadline) {
    mediaPoll(m);
    pumpEvents(noop);
    if (cond()) return true;
  }
  return cond();
}

function near(a: number, b: number, tol: number): boolean { return a >= b - tol && a <= b + tol; }

init();
const win = windowCreate(64, 48, "media", false);
const other = windowCreate(32, 32, "other", false);

// --- a video file
const clip = mediaOpen(win, at("clip.mp4"));
ok("open returns a handle", clip > 0, "got " + String(clip));
ok("seeking before the streams are known is refused", mediaSeek(clip, 100) === ERR_ARG, "");
ok("the file loads, paused", until(clip, () => mediaState(clip) === MEDIA_PAUSED, 5000),
   "state " + String(mediaState(clip)) + " " + mediaError(clip));
ok("duration is the file's", near(mediaDurationMs(clip), 2000, 80), String(mediaDurationMs(clip)));
ok("frame size is the file's", mediaWidth(clip) === 64 && mediaHeight(clip) === 48,
   String(mediaWidth(clip)) + "x" + String(mediaHeight(clip)));
ok("no failure text while nothing failed", mediaError(clip) === "", mediaError(clip));
ok("waveform bins below the bound are refused", mediaWaveformStart(clip, 7) === ERR_ARG, "");
ok("waveform bins above the bound are refused", mediaWaveformStart(clip, 257) === ERR_ARG, "");
ok("audio+video waveform analysis starts", mediaWaveformStart(clip, 16) === 0, "");
ok("audio+video waveform becomes ready", until(clip, () => mediaWaveformState(clip) === 2, 5000),
   mediaWaveformError(clip));
ok("audio+video waveform has the requested bins", mediaWaveformCount(clip) === 16,
   String(mediaWaveformCount(clip)));
ok("the same waveform request is idempotent", mediaWaveformStart(clip, 16) === 0, "");
ok("a different second waveform shape is refused", mediaWaveformStart(clip, 32) === ERR_ARG, "");
let clipWaveBounded = true;
for (let i = 0; i < mediaWaveformCount(clip); i++) {
  const peak = mediaWaveformPeakX1000(clip, i);
  if (peak < 0 || peak > 1000) clipWaveBounded = false;
}
ok("every audio+video peak is normalized", clipWaveBounded, "");

ok("the first frame arrives while paused", until(clip, () => mediaFrames(clip) > 0, 3000), String(mediaFrames(clip)));
ok("nothing is seeking yet", !mediaSeeking(clip), "");

// Seeks land on the frame asked for: the second half of the clip is blue.
ok("seek is accepted once loaded", mediaSeek(clip, 1500) === 0, "");
ok("a seek is in flight until its frame lands", mediaSeeking(clip), "");
ok("the seeked frame arrives while paused", until(clip, () => !mediaSeeking(clip) && mediaTimeMs(clip) === 1500, 3000),
   "seeking " + String(mediaSeeking(clip)) + " frames " + String(mediaFrames(clip)) + " time " + String(mediaTimeMs(clip)));
clear(win, 0, 0, 0);
ok("drawing the frame works", mediaDraw(win, clip, 0, 0, 64, 48, 0, 0, 0, 0, 255) === 0, "");
capture(win, at("at1500.bmp"));
ok("a frame cannot be drawn into another window", mediaDraw(other, clip, 0, 0, 32, 32, 0, 0, 0, 0, 255) === ERR_ARG, "");

mediaSeek(clip, 500);
ok("seeking back lands on the earlier frame", until(clip, () => !mediaSeeking(clip) && mediaTimeMs(clip) === 500, 3000),
   "seeking " + String(mediaSeeking(clip)) + " time " + String(mediaTimeMs(clip)));
clear(win, 0, 0, 0);
mediaDraw(win, clip, 0, 0, 64, 48, 0, 0, 0, 0, 255);
capture(win, at("at500.bmp"));

// Play to the end. The clock runs in real time under the null audio output.
ok("play is accepted", mediaPlay(clip) === 0, "");
ok("playing is reported", until(clip, () => mediaState(clip) === MEDIA_PLAYING, 2000), String(mediaState(clip)));
ok("the end is reported", until(clip, () => mediaState(clip) === MEDIA_ENDED, 6000),
   "state " + String(mediaState(clip)) + " at " + String(mediaTimeMs(clip)));
ok("the clock stops at the last frame", near(mediaTimeMs(clip), 1900, 150), String(mediaTimeMs(clip)));
until(clip, () => false, 300);
ok("ended sticks", mediaState(clip) === MEDIA_ENDED, String(mediaState(clip)));
ok("the last frame is still drawable", mediaDraw(win, clip, 0, 0, 64, 48, 0, 0, 0, 0, 255) === 0, "");

// Play again from the end: starts over.
mediaPlay(clip);
ok("playing from the end starts over", until(clip, () => mediaState(clip) === MEDIA_PLAYING && mediaTimeMs(clip) < 800, 3000),
   "state " + String(mediaState(clip)) + " at " + String(mediaTimeMs(clip)));
ok("pause is accepted", mediaPause(clip) === 0, "");
ok("paused is reported", until(clip, () => mediaState(clip) === MEDIA_PAUSED, 2000), String(mediaState(clip)));
const held = mediaTimeMs(clip);
until(clip, () => false, 300);
ok("the clock holds while paused", mediaTimeMs(clip) === held, String(held) + " then " + String(mediaTimeMs(clip)));
ok("a seek past the end ends", mediaSeek(clip, 9000) === 0 && until(clip, () => mediaState(clip) === MEDIA_ENDED, 3000),
   String(mediaState(clip)));

// --- playback rate, in the clock. From the end, play starts over; a two
// second clip at 2x is over inside 1.5 s of wall time, which at 1x it cannot be.
ok("a video reads real time by default", mediaRateX1000(clip) === 1000, String(mediaRateX1000(clip)));
ok("a refused rate leaves the rate alone", mediaSetRate(clip, 4001) === ERR_ARG && mediaRateX1000(clip) === 1000,
   String(mediaRateX1000(clip)));
ok("2x is accepted while ended", mediaSetRate(clip, 2000) === 0 && mediaRateX1000(clip) === 2000, String(mediaRateX1000(clip)));
const from2x = nowMs();
mediaPlay(clip);
// The first polls after play can still read the old end, so the replay must
// be seen under way before its end counts.
ok("at 2x the replay gets under way", until(clip, () => mediaState(clip) === MEDIA_PLAYING && mediaTimeMs(clip) < 1000, 1000),
   "state " + String(mediaState(clip)) + " at " + String(mediaTimeMs(clip)));
ok("at 2x the clip is over inside 1.5 s",
   until(clip, () => mediaState(clip) === MEDIA_ENDED, 1500 - (nowMs() - from2x)) && nowMs() - from2x <= 1500,
   "state " + String(mediaState(clip)) + " at " + String(mediaTimeMs(clip)) + " after " + String(nowMs() - from2x) + " ms");
ok("the clock still reads the file's own time", near(mediaTimeMs(clip), 1900, 150), String(mediaTimeMs(clip)));
ok("back to 1x", mediaSetRate(clip, 1000) === 0 && mediaRateX1000(clip) === 1000, String(mediaRateX1000(clip)));
mediaPlay(clip);
ok("at 1x the same wall time leaves the clip playing",
   !until(clip, () => mediaState(clip) === MEDIA_ENDED, 1200) && mediaState(clip) === MEDIA_PLAYING && mediaTimeMs(clip) < 1700,
   "state " + String(mediaState(clip)) + " at " + String(mediaTimeMs(clip)));
mediaPause(clip);

// --- other containers
const webm = mediaOpen(win, at("clip.webm"));
ok("webm loads", until(webm, () => mediaState(webm) === MEDIA_PAUSED, 5000), mediaError(webm));
ok("webm has the same picture and length", mediaWidth(webm) === 64 && near(mediaDurationMs(webm), 2000, 80),
   String(mediaWidth(webm)) + " " + String(mediaDurationMs(webm)));
mediaClose(webm);

// --- audio only
const tone = mediaOpen(win, at("tone.ogg"));
ok("audio loads", until(tone, () => mediaState(tone) === MEDIA_PAUSED, 5000), mediaError(tone));
ok("audio has no picture", mediaWidth(tone) === 0 && mediaHeight(tone) === 0 && mediaFrames(tone) === 0,
   String(mediaWidth(tone)) + "x" + String(mediaHeight(tone)));
ok("audio duration is the file's", near(mediaDurationMs(tone), 1500, 80), String(mediaDurationMs(tone)));
ok("drawing an audio player draws nothing and is fine", mediaDraw(win, tone, 0, 0, 64, 48, 0, 0, 0, 0, 255) === 0, "");
ok("the default playback rate is 1x", mediaRateX1000(tone) === 1000, String(mediaRateX1000(tone)));
ok("rates below the public range are refused", mediaSetRate(tone, 249) === ERR_ARG, "");
ok("rates above the public range are refused", mediaSetRate(tone, 4001) === ERR_ARG, "");
ok("2x playback is accepted", mediaSetRate(tone, 2000) === 0 && mediaRateX1000(tone) === 2000,
   String(mediaRateX1000(tone)));
const toneStarted = nowMs();
mediaPlay(tone);
ok("audio plays to the end", until(tone, () => mediaState(tone) === MEDIA_ENDED, 5000),
   "state " + String(mediaState(tone)) + " at " + String(mediaTimeMs(tone)));
ok("2x advances the clock faster", nowMs() - toneStarted < 1300,
   String(nowMs() - toneStarted) + "ms");
mediaClose(tone);
ok("setting rate on a closed handle is stale", mediaSetRate(tone, 1000) === ERR_HANDLE, "");

// --- bounded waveform content. The generated file is quiet for one second,
// then loud for one second; returned bins must describe that actual envelope.
const shaped = mediaOpen(win, at("wave.ogg"));
ok("shaped audio loads", until(shaped, () => mediaState(shaped) === MEDIA_PAUSED, 5000), mediaError(shaped));
ok("audio-only waveform analysis starts", mediaWaveformStart(shaped, 20) === 0, "");
ok("audio-only waveform becomes ready", until(shaped, () => mediaWaveformState(shaped) === 2, 5000),
   mediaWaveformError(shaped));
ok("audio-only waveform returns twenty bins", mediaWaveformCount(shaped) === 20,
   String(mediaWaveformCount(shaped)));
let quietPeak = 0;
let loudPeak = 0;
for (let i = 0; i < 8; i++) quietPeak = Math.max(quietPeak, mediaWaveformPeakX1000(shaped, i));
for (let i = 12; i < 20; i++) loudPeak = Math.max(loudPeak, mediaWaveformPeakX1000(shaped, i));
ok("waveform distinguishes quiet and loud sections", loudPeak > 50 && loudPeak > quietPeak * 8,
   "quiet " + String(quietPeak) + " loud " + String(loudPeak));
ok("ready waveform has no error", mediaWaveformError(shaped) === "", mediaWaveformError(shaped));
mediaClose(shaped);
ok("waveform access after disposal is stale", mediaWaveformState(shaped) === ERR_HANDLE, "");

// --- a probe measures a file without playing it: the length and the waveform
// arrive, and a video's picture is never decoded.
const probed = mediaProbe(win, at("wave.ogg"));
ok("a probe opens", probed > 0, String(probed));
ok("a probe learns the streams", until(probed, () => mediaState(probed) === MEDIA_PAUSED, 5000),
   mediaError(probed));
ok("a probe reports the length", near(mediaDurationMs(probed), 2000, 150),
   String(mediaDurationMs(probed)));
ok("a probe's waveform analysis starts", mediaWaveformStart(probed, 20) === 0, "");
ok("a probe's waveform becomes ready", until(probed, () => mediaWaveformState(probed) === 2, 5000),
   mediaWaveformError(probed));
ok("a probe's waveform has the requested bins", mediaWaveformCount(probed) === 20,
   String(mediaWaveformCount(probed)));
mediaClose(probed);
const probedClip = mediaProbe(win, at("clip.mp4"));
ok("a probed video learns the streams",
   until(probedClip, () => mediaState(probedClip) === MEDIA_PAUSED, 5000), mediaError(probedClip));
ok("a probed video decodes no picture",
   mediaWidth(probedClip) === 0 && mediaFrames(probedClip) === 0,
   String(mediaWidth(probedClip)) + " " + String(mediaFrames(probedClip)));
ok("a probed video has no still", mediaStill(probedClip, 32) < 0, String(mediaStill(probedClip, 32)));
mediaClose(probedClip);

// --- listening to a video plays its sound and never decodes its picture
const heard = mediaListen(win, at("clip.mp4"));
ok("a video opens to be heard", heard > 0, String(heard));
ok("a heard video learns the streams", until(heard, () => mediaState(heard) === MEDIA_PAUSED, 5000),
   mediaError(heard));
ok("a heard video has its length", mediaDurationMs(heard) > 0, String(mediaDurationMs(heard)));
ok("a heard video plays", mediaPlay(heard) === 0 &&
   until(heard, () => mediaState(heard) === MEDIA_PLAYING && mediaTimeMs(heard) > 200, 3000),
   String(mediaState(heard)) + " " + String(mediaTimeMs(heard)));
ok("a heard video decodes no picture", mediaWidth(heard) === 0 && mediaFrames(heard) === 0,
   String(mediaWidth(heard)) + " " + String(mediaFrames(heard)));
mediaClose(heard);

// A preview shows the opening frame without sound; a still of it is an image
// of its own, scaled down, that outlives the player.
const imagesBefore = imageCount();
const previewed = mediaPreview(win, at("clip.mp4"));
ok("a preview opens", previewed > 0, String(previewed));
ok("no still before the first frame", mediaStill(previewed, 32) < 0, "");
ok("a preview shows its opening frame",
   until(previewed, () => mediaFrames(previewed) > 0, 5000), mediaError(previewed));
ok("a still smaller than 16 is refused", mediaStill(previewed, 8) === ERR_ARG, "");
const still = mediaStill(previewed, 32);
ok("a still is taken", still > 0, String(still));
ok("the still is scaled to the side asked for, in proportion",
   imageWidth(still) === 32 && imageHeight(still) === 24,
   String(imageWidth(still)) + "x" + String(imageHeight(still)));
const fullStill = mediaStill(previewed, 4096);
ok("a still is never scaled up", imageWidth(fullStill) === 64 && imageHeight(fullStill) === 48,
   String(imageWidth(fullStill)) + "x" + String(imageHeight(fullStill)));
imageClose(fullStill);
mediaClose(previewed);
clear(win, 0, 0, 0);
ok("the still outlives its player", imageWidth(still) === 32, "");
imageDraw(win, still, 0, 0, 64, 48, 0, 0, 0, 0, 255);
capture(win, at("still.bmp"));
imageClose(still);
ok("closed stills leave no image behind", imageCount() === imagesBefore, String(imageCount()));

// A frame red above and blue below shows the right way up, on screen and in a
// still: a GPU-drawn frame is easily flipped.
const split = mediaPreview(win, at("split.mp4"));
ok("a split frame arrives", until(split, () => mediaFrames(split) > 0, 5000), mediaError(split));
clear(win, 0, 0, 0);
mediaDraw(win, split, 0, 0, 64, 48, 0, 0, 0, 0, 255);
capture(win, at("split-frame.bmp"));
const splitStill = mediaStill(split, 64);
ok("a still of the split frame is taken", splitStill > 0, String(splitStill));
mediaClose(split);
clear(win, 0, 0, 0);
imageDraw(win, splitStill, 0, 0, 64, 48, 0, 0, 0, 0, 255);
capture(win, at("split-still.bmp"));
imageClose(splitStill);

const mp3 = mediaOpen(win, at("tone.mp3"));
ok("mp3 loads", until(mp3, () => mediaState(mp3) === MEDIA_PAUSED, 5000), mediaError(mp3));
ok("mp3 duration is the file's", near(mediaDurationMs(mp3), 1500, 120), String(mediaDurationMs(mp3)));
mediaClose(mp3);

// --- failures are states, not aborts
const missing = mediaOpen(win, at("missing.mp4"));
ok("a missing file opens into a player", missing > 0, String(missing));
ok("and then fails", until(missing, () => mediaState(missing) === MEDIA_FAILED, 5000), String(mediaState(missing)));
ok("with a reason", mediaError(missing).length > 0, mediaError(missing));
ok("play on a failed player is refused", mediaPlay(missing) === ERR_ARG, "");
ok("seek on a failed player is refused", mediaSeek(missing, 0) === ERR_ARG, "");
ok("rate on a failed player is refused", mediaSetRate(missing, 1000) === ERR_ARG, "");
mediaClose(missing);
const text = mediaOpen(win, at("notmedia.txt"));
ok("a file that is not media fails", until(text, () => mediaState(text) === MEDIA_FAILED, 5000), String(mediaState(text)));
ok("and says the format is not recognised", mediaError(text).indexOf("format") >= 0, mediaError(text));
mediaClose(text);

// A file is played as itself and never as a list of other things to open: a
// playlist naming a real clip must not start that clip.
const list = mediaOpen(win, at("list.m3u"));
ok("a playlist is not followed", until(list, () => mediaState(list) === MEDIA_FAILED, 5000),
   String(mediaState(list)));
ok("and nothing of the clip it names is loaded", mediaDurationMs(list) === 0 && mediaWidth(list) === 0,
   String(mediaDurationMs(list)));
ok("its waveform is refused too", mediaWaveformStart(list, 16) !== 0 ||
   until(list, () => mediaWaveformState(list) === -1, 5000), String(mediaWaveformState(list)));
mediaClose(list);

// --- a clip that loops, as a GIF does: playing at once, silent, and starting
// over at its end instead of stopping there.
const looping = mediaLoop(win, at("clip.mp4"));
ok("a looping clip opens", looping > 0, String(looping));
ok("and plays by itself", until(looping, () => mediaState(looping) === MEDIA_PLAYING && mediaTimeMs(looping) > 200, 3000),
   "state " + String(mediaState(looping)) + " at " + String(mediaTimeMs(looping)));
ok("its first frame arrives", until(looping, () => mediaFrames(looping) > 0, 3000), String(mediaFrames(looping)));
let wrapped = false;
let endedOnce = false;
let latest = 0;
until(looping, () => {
  const t = mediaTimeMs(looping);
  if (mediaState(looping) === MEDIA_ENDED) endedOnce = true;
  if (t > 1200) latest = t;
  if (latest > 0 && t < 600) wrapped = true;
  return wrapped;
}, 5000);
ok("past its end it starts over", wrapped, "latest " + String(latest) + " now " + String(mediaTimeMs(looping)));
ok("and never reports the end", !endedOnce && mediaState(looping) === MEDIA_PLAYING, String(mediaState(looping)));
ok("a looping clip closes", mediaClose(looping) === 0, "");

// --- disposal and limits
const cancelledWave = mediaOpen(win, at("clip.mp4"));
ok("a disposable waveform worker starts", mediaWaveformStart(cancelledWave, 64) === 0, "");
ok("closing joins a waveform worker safely", mediaClose(cancelledWave) === 0, "");
ok("the joined waveform handle is stale", mediaWaveformState(cancelledWave) === ERR_HANDLE, "");
ok("closing works", mediaClose(clip) === 0, "");
ok("a closed handle is stale", mediaState(clip) === ERR_HANDLE && mediaClose(clip) === ERR_HANDLE, String(mediaState(clip)));
ok("nothing is left open", mediaCount() === 0, String(mediaCount()));
const many: number[] = [];
for (let i = 0; i < 16; i++) many.push(mediaProbe(win, at("tone.ogg")));
ok("sixteen players open at once", many[15]! > 0, String(many[15]!));
ok("a seventeenth is refused as full", mediaProbe(win, at("tone.ogg")) === ERR_FULL, "");
for (let i = 0; i < 16; i++) mediaClose(many[i]!);
ok("all sixteen close", mediaCount() === 0, String(mediaCount()));
ok("a stale window is refused", mediaOpen(9999, at("tone.ogg")) === ERR_HANDLE, "");

// In a see-through window the picture is still opaque: the desktop shows
// round a video, never through it.
const see = windowCreate(64, 48, "see-through", false, true);
const seeClip = mediaPreview(see, at("split.mp4"));
ok("a clip in a see-through window shows a frame", until(seeClip, () => mediaFrames(seeClip) > 0, 5000), mediaError(seeClip));
clear(see, 0, 0, 0, 0);
mediaDraw(see, seeClip, 0, 0, 64, 48, 0, 0, 0, 0, 255);
capture(see, at("see.bmp"));
const seeBytes = readFileSync(at("see.bmp"));
const seeAt = seeBytes.readUInt32LE(10) + (48 - 1 - 6) * 64 * 4 + 32 * 4;
ok("a frame in a see-through window is opaque",
   seeBytes.readUInt16LE(28) === 32 && seeBytes[seeAt + 3] === 255 && seeBytes[seeAt + 2]! > 200,
   "bpp " + String(seeBytes.readUInt16LE(28)) + " bgra " + String(seeBytes[seeAt]) + "," + String(seeBytes[seeAt + 1]) +
   "," + String(seeBytes[seeAt + 2]) + "," + String(seeBytes[seeAt + 3]));
// Closing the window under a live player leaves the player to be closed.
windowDestroy(see);
ok("a player outlives its window without a still", mediaStill(seeClip, 32) < 0, "");
ok("and still closes", mediaClose(seeClip) === 0 && mediaCount() === 0, String(mediaCount()));

windowDestroy(other);
windowDestroy(win);
quit();
console.log("");
console.log("media: " + String(passed) + " passed, " + String(failed) + " failed");
process.exit(failed === 0 ? 0 : 1);
