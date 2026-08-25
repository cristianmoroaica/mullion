// The image decoder against real files: the formats it reads, the ones it
// refuses, and that refusing is a code rather than an abort. Fixtures come
// from tests/images.sh in MULLION_IMAGE_DIR.
import { init, quit, windowCreate, windowDestroy } from "../../runtime/native.js";
import { imageTry, imageWidth, imageHeight, imageClose, imageCount, imageDecode } from "../../runtime/native.js";
import { ERR_DECODE, ERR_IO, ERR_LIMIT } from "../../runtime/native.js";
import { Style, Tree } from "../../runtime/dom.js";
import { begin, flushImageErrors, image, imageOnError, imageStatus, useImageWindow } from "../../runtime/elements.js";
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

windowDestroy(win);
quit();

console.log("");
console.log("images: " + String(passed) + " passed, " + String(failed) + " failed");
if (failed > 0) process.exit(1);
