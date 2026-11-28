// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The image decoder against real files: the formats it reads, the ones it
// refuses, and that refusing is a code rather than an abort. Fixtures come
// from tests/images.sh in MULLION_IMAGE_DIR.
import { init, quit, windowCreate, windowDestroy } from "../../runtime/native.js";
import { imageTry, imageWidth, imageHeight, imageClose, imageCount, imageDecode } from "../../runtime/native.js";
import { imageTryWithin, imageSourceWidth, imageSourceHeight, imageBytes } from "../../runtime/native.js";
import { ERR_DECODE, ERR_IO, ERR_LIMIT } from "../../runtime/native.js";
import { capture, clear, fillRect, strokeRoundRect, imageAnimDue, imageDraw, imageFrames, nowMs } from "../../runtime/native.js";
import { Style, Tree } from "../../runtime/dom.js";
import {
  begin, flushImageErrors, image, imageCacheBytes, imageFrameDone, imageOnError, imageStatus, keepImage,
  useImageWindow,
} from "../../runtime/elements.js";
import { readFileSync } from "node:fs";

let passed = 0;
let failed = 0;

function ok(name: string, cond: boolean, detail: string): void {
  if (cond) { passed++; console.log("  ok   " + name); }
  else { failed++; console.log("  FAIL " + name + "  " + detail); }
}

const dir = process.env["MULLION_IMAGE_DIR"];
if (dir === undefined || dir.length === 0) {
  console.log("images: MULLION_IMAGE_DIR is not set");
  process.exit(1);
}
const at = (name: string): string => dir + "/" + name;

init();
const win = windowCreate(200, 200, "images", false);

function decodes(name: string, w: number, h: number): void {
  const handle = imageTry(win, at(name));
  ok(name + " decodes", handle > 0, "code " + String(handle));
  if (handle > 0) {
    ok(name + " has its size", imageWidth(handle) === w && imageHeight(handle) === h,
       String(imageWidth(handle)) + "x" + String(imageHeight(handle)));
    imageClose(handle);
  }
}

decodes("good.png", 16, 16);
decodes("good.jpg", 24, 16);
decodes("good.gif", 40, 30);
decodes("good.webp", 32, 24);
decodes("anim.gif", 20, 10);
decodes("anim.webp", 20, 10);
// Content decides, not the extension.
decodes("mislabeled.gif", 16, 16);

// Refusals, each with its own code.
ok("a missing file is unreadable", imageTry(win, at("nope.png")) === ERR_IO, String(imageTry(win, at("nope.png"))));
ok("a text file is not an image", imageTry(win, at("notimage.txt")) === ERR_DECODE, String(imageTry(win, at("notimage.txt"))));
ok("a truncated PNG is damaged", imageTry(win, at("truncated.png")) === ERR_DECODE, String(imageTry(win, at("truncated.png"))));
ok("a truncated WebP is damaged", imageTry(win, at("truncated.webp")) === ERR_DECODE, String(imageTry(win, at("truncated.webp"))));
ok("a 40000x40000 header is refused before decoding", imageTry(win, at("huge.png")) === ERR_LIMIT,
   String(imageTry(win, at("huge.png"))));
ok("a huge WebP canvas is refused from its header", imageTry(win, at("huge.webp")) === ERR_LIMIT,
   String(imageTry(win, at("huge.webp"))));
ok("a huge GIF screen is refused from its header", imageTry(win, at("huge.gif")) === ERR_LIMIT,
   String(imageTry(win, at("huge.gif"))));
ok("refusals hold no image slots", imageCount() === 0, String(imageCount()));

// Bytes already in hand take the same door.
const webpBytes = readFileSync(at("good.webp"));
const fromBytes = imageDecode(win, webpBytes);
ok("webp bytes decode", fromBytes > 0 && imageWidth(fromBytes) === 32, String(fromBytes));
if (fromBytes > 0) imageClose(fromBytes);

// The element: a bad src lays out, reports, and calls its handler once, after
// the render -- never inside it.
const t = new Tree();
begin(t);
useImageWindow(win);
let heard: string[] = [];
let duringRender = false;
const s = new Style();
const root = t.create(1, new Style());
const bad = imageOnError(s, "bad", at("truncated.png"), (reason: string) => { heard.push(reason); duringRender = true; });
duringRender = heard.length > 0;
const good = image(s, "good", at("good.webp"));
t.node(root).children = [bad, good];
t.root = root;
ok("handler is not called during the render", !duringRender, "");
ok("a bad src still yields a node", t.node(bad).image <= 0 && t.node(bad).imgW === 0, String(t.node(bad).image));
ok("a good src carries its pixel size", t.node(good).imgW === 32 && t.node(good).imgH === 24,
   String(t.node(good).imgW) + "x" + String(t.node(good).imgH));
ok("flush runs the handler once with the reason", flushImageErrors() && heard.length === 1 &&
   heard[0] === "not an image this build decodes, or a damaged one", heard.join("|"));
imageOnError(s, "bad2", at("truncated.png"), (reason: string) => { heard.push(reason); });
ok("a cached failure does not fire again", !flushImageErrors() && heard.length === 1, String(heard.length));
const st = imageStatus(at("truncated.png"));
ok("status of a failed src says why", !st.ready && st.error.length > 0, st.error);
const okSt = imageStatus(at("good.webp"));
ok("status of a good src has its size", okSt.ready && okSt.width === 32 && okSt.height === 24 && okSt.error === "",
   String(okSt.width));
const unseen = imageStatus(at("never.png"));
ok("an unseen src is neither", !unseen.ready && unseen.error === "", "");

// Decoding for a box: a picture larger than the box both ways keeps only the
// pixels that cover it, at its own shape, and still knows its own size.
const within = imageTryWithin(win, at("big.png"), 64, 64);
ok("a picture decodes for a box", within > 0, String(within));
if (within > 0) {
  ok("it keeps just enough to cover the box", imageWidth(within) === 80 && imageHeight(within) === 64,
     String(imageWidth(within)) + "x" + String(imageHeight(within)));
  ok("it knows its own size", imageSourceWidth(within) === 1000 && imageSourceHeight(within) === 800,
     String(imageSourceWidth(within)) + "x" + String(imageSourceHeight(within)));
  ok("it holds the bytes of what it kept", imageBytes(within) === 80 * 64 * 4, String(imageBytes(within)));
  imageClose(within);
}
const small = imageTryWithin(win, at("good.png"), 64, 64);
ok("a picture smaller than its box keeps every pixel", small > 0 && imageWidth(small) === 16, String(small));
if (small > 0) imageClose(small);

// The element: a box of fixed size decodes for that size; one without takes
// the whole picture, as a second entry.
function frame(build: (t: Tree) => number[]): Tree {
  const ft = new Tree();
  begin(ft);
  const r = ft.create(1, new Style());
  ft.node(r).children = build(ft);
  ft.root = r;
  imageFrameDone();
  return ft;
}
const tile = new Style();
tile.width = 50;
tile.height = 40;
const before = imageCacheBytes();
let tileNode = -1;
let wholeNode = -1;
let shown = frame((ft: Tree) => {
  tileNode = image(tile, "tile", at("big.png"));
  wholeNode = image(s, "whole", at("big.png"));
  return [tileNode, wholeNode];
});
ok("a tile holds a tile's pixels", shown.node(tileNode).imgW === 80 && shown.node(tileNode).imgH === 64,
   String(shown.node(tileNode).imgW) + "x" + String(shown.node(tileNode).imgH));
ok("an unsized box holds every pixel", shown.node(wholeNode).imgW === 1000 && shown.node(wholeNode).imgH === 800,
   String(shown.node(wholeNode).imgW));
ok("both are held while drawn, over budget or not",
   imageCacheBytes() - before === (80 * 64 + 1000 * 800) * 4, String(imageCacheBytes() - before));
const bigSt = imageStatus(at("big.png"));
ok("status gives the picture's own size", bigSt.ready && bigSt.width === 1000 && bigSt.height === 800,
   String(bigSt.width) + "x" + String(bigSt.height));

// A smaller box takes the tile already held rather than the whole picture.
const smaller = new Style();
smaller.width = 30;
smaller.height = 30;
let reuseNode = -1;
shown = frame((ft: Tree) => { reuseNode = image(smaller, "tile2", at("big.png")); tileNode = image(tile, "tile", at("big.png")); return [reuseNode, tileNode]; });
ok("a smaller box reuses the smallest picture that covers it", shown.node(reuseNode).imgW === 80,
   String(shown.node(reuseNode).imgW));
ok("a frame without the whole picture lets it go when over budget",
   imageCacheBytes() === 80 * 64 * 4, String(imageCacheBytes()));
ok("its size is still known after its pixels went", imageStatus(at("big.png")).width === 1000, "");

// A picture handed over with keepImage cannot be loaded again, so it stays.
const still = imageTry(win, at("big.png"));
keepImage("still-frame", still);
frame((ft: Tree) => []);
frame((ft: Tree) => []);
ok("a kept picture is never let go, the rest go once nothing draws them",
   imageCacheBytes() === 1000 * 800 * 4 && imageWidth(still) === 1000, String(imageCacheBytes()));

// Animations: every frame is kept, and the one drawn is the one the clock is
// on, counted from the first time the picture is drawn.
function frameCount(name: string): number {
  const handle = imageTry(win, at(name));
  if (handle <= 0) return handle;
  const n = imageFrames(handle);
  imageClose(handle);
  return n;
}
ok("a GIF that moves keeps both its frames", frameCount("anim.gif") === 2, String(frameCount("anim.gif")));
ok("an animated WebP keeps both its frames", frameCount("anim.webp") === 2, String(frameCount("anim.webp")));
ok("an APNG keeps both its frames", frameCount("anim.png") === 2, String(frameCount("anim.png")));
ok("a still GIF is one frame", frameCount("good.gif") === 1, String(frameCount("good.gif")));
ok("a still PNG is one frame", frameCount("good.png") === 1, String(frameCount("good.png")));
ok("an animation too wide to decode as one shows still", frameCount("wide-anim.gif") === 1,
   String(frameCount("wide-anim.gif")));

// One pixel of a capture, as "r", "g", "b", "w" (white) or "k" (black).
function hueAt(path: string, x: number, y: number): string {
  const b = readFileSync(path);
  const offset = b.readUInt32LE(10);
  const width = b.readInt32LE(18);
  const height = b.readInt32LE(22);
  const bytes = b.readUInt16LE(28) / 8;
  const row = height > 0 ? height - 1 - y : y;
  const at = offset + row * Math.ceil(width * bytes / 4) * 4 + x * bytes;
  const blue = b[at]!, green = b[at + 1]!, red = b[at + 2]!;
  if (red > 200 && green > 200 && blue > 200) return "w";
  if (red < 40 && green < 40 && blue < 40) return "k";
  if (red > green && red > blue) return "r";
  return blue > green ? "b" : "g";
}
function waitMs(ms: number): void {
  const until = nowMs() + ms;
  while (nowMs() < until) { /* the clock is all an animation follows */ }
}
function shot(img: number, r: number, g: number, b: number, name: string): string {
  clear(win, r, g, b);
  imageDraw(win, img, 0, 0, 20, 10, 0, 0, 0, 0, 255);
  capture(win, at(name));
  return hueAt(at(name), 5, 5);
}

ok("nothing drawn, nothing due", imageAnimDue(win) < 0, String(imageAnimDue(win)));
for (const name of ["anim.gif", "anim.webp", "anim.png"]) {
  const moving = imageTry(win, at(name));
  ok(name + " shows its first frame first", shot(moving, 0, 0, 0, "first.bmp") === "r", "");
  const due = imageAnimDue(win);
  ok(name + " drawn says when its next frame is due", due >= 0 && due <= 100, String(due));
  ok(name + " asked once, forgets", imageAnimDue(win) < 0, "");
  waitMs(130);
  ok(name + " shows its second frame a tenth of a second on", shot(moving, 0, 0, 0, "second.bmp") === "b", "");
  waitMs(100);
  ok(name + " starts over after its last frame", shot(moving, 0, 0, 0, "again.bmp") === "r", "");
  imageClose(moving);
  imageAnimDue(win);
}
const clearFirst = imageTry(win, at("clear.webp"));
ok("a clear frame shows what is behind it", shot(clearFirst, 255, 255, 255, "clear.bmp") === "w", "");
waitMs(230);
ok("and the next frame is painted over it", shot(clearFirst, 255, 255, 255, "lime.bmp") === "g", "");
imageClose(clearFirst);
const stillOne = imageTry(win, at("good.png"));
imageAnimDue(win);
shot(stillOne, 0, 0, 0, "still.bmp");
ok("a still picture asks for no frames", imageAnimDue(win) < 0, "");
imageClose(stillOne);

// An animation decoded for a small box keeps frames of that size only.
const tileAnim = imageTryWithin(win, at("anim.gif"), 10, 5);
ok("an animation for a box keeps frames that cover it",
   tileAnim > 0 && imageWidth(tileAnim) === 10 && imageHeight(tileAnim) === 5 && imageSourceWidth(tileAnim) === 20,
   String(tileAnim));
ok("and holds the bytes of every frame", tileAnim > 0 && imageBytes(tileAnim) === 10 * 5 * 4 * 3, String(imageBytes(tileAnim)));
if (tileAnim > 0) imageClose(tileAnim);
const animSt = (() => { frame((ft: Tree) => [image(s, "moving", at("anim.png"))]); return imageStatus(at("anim.png")); })();
ok("status says a picture moves", animSt.ready && animSt.frames === 2, String(animSt.frames));

// A see-through window keeps its alpha, premultiplied as the compositor reads
// it: a half-clear orange ground, and an opaque square drawn over it.
function bgraAt(path: string, x: number, y: number): number[] {
  const b = readFileSync(path);
  const offset = b.readUInt32LE(10);
  const width = b.readInt32LE(18);
  const height = b.readInt32LE(22);
  const bytes = b.readUInt16LE(28) / 8;
  const row = height > 0 ? height - 1 - y : y;
  const p = offset + row * Math.ceil(width * bytes / 4) * 4 + x * bytes;
  return [b[p]!, b[p + 1]!, b[p + 2]!, bytes === 4 ? b[p + 3]! : 255];
}
const glass = windowCreate(40, 40, "glass", false, true);
clear(glass, 200, 100, 50, 128);
fillRect(glass, 20, 0, 20, 40, 0, 0, 255, 255);
fillRect(glass, 0, 20, 20, 20, 255, 255, 255, 128);
capture(glass, at("glass.bmp"));
const ground = bgraAt(at("glass.bmp"), 5, 5);
ok("a see-through window keeps the alpha of its ground", ground[3] === 128, ground.join(","));
ok("its colour premultiplied by that alpha",
   Math.abs(ground[2]! - 100) <= 1 && Math.abs(ground[1]! - 50) <= 1 && Math.abs(ground[0]! - 25) <= 1, ground.join(","));
const solid = bgraAt(at("glass.bmp"), 30, 5);
ok("paint that is opaque is opaque there", solid[3] === 255 && solid[0] === 255 && solid[2] === 0, solid.join(","));
const over = bgraAt(at("glass.bmp"), 5, 30);
ok("translucent paint over it stays premultiplied",
   Math.abs(over[3]! - 192) <= 2 && Math.abs(over[2]! - 178) <= 2 && Math.abs(over[1]! - 153) <= 2 && Math.abs(over[0]! - 140) <= 2,
   over.join(","));
windowDestroy(glass);

// A border with a radius follows the corner: the corner pixel itself stays
// the ground, the middle of each side is the border, the inside is the ground.
const rim = windowCreate(40, 40, "rim", false);
clear(rim, 0, 0, 0);
strokeRoundRect(rim, 0, 0, 40, 40, 12, 2, 255, 255, 255, 255);
capture(rim, at("rim.bmp"));
const rimAt = (x: number, y: number): number => bgraAt(at("rim.bmp"), x, y)[2]!;
ok("a rounded border leaves its corner pixel clear", rimAt(0, 0) === 0, String(rimAt(0, 0)));
ok("and draws the middle of each side", rimAt(20, 0) === 255 && rimAt(20, 39) === 255 && rimAt(0, 20) === 255 && rimAt(39, 20) === 255,
   [rimAt(20, 0), rimAt(20, 39), rimAt(0, 20), rimAt(39, 20)].join(","));
ok("and is as thick as it says", rimAt(20, 1) === 255 && rimAt(20, 2) === 0, String(rimAt(20, 1)) + "," + String(rimAt(20, 2)));
ok("and bends round the corner", rimAt(4, 4) > 100 && rimAt(8, 8) === 0, String(rimAt(4, 4)) + "," + String(rimAt(8, 8)));
windowDestroy(rim);

windowDestroy(win);
quit();

console.log("");
console.log("images: " + String(passed) + " passed, " + String(failed) + " failed");
if (failed > 0) process.exit(1);
