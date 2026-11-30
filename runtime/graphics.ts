// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// What a <canvas> draws with: a small path API in the canvas's own logical
// pixels, flattened and tessellated here and handed to native code as one
// batch of triangles per fill or stroke.
//
// Edges are antialiased with a fringe, the technique mu_image_draw_round
// uses: a strip a pixel wide centred on the outline, at the shape's full
// coverage half a pixel inside it and none half a pixel outside, so each
// pixel along an edge is covered about as much as the shape overlaps it.
// Every point is covered exactly once, so a translucent colour shows no
// darker seams or joints.

import { hexColor } from "./dom.js";
import { ascent, get, lineHeight, width } from "./fonts.js";
import { drawText, drawTriangles } from "./native.js";

/** How far the fringe reaches either side of the outline. */
const FRINGE = 0.5;
/** The most a chord of a flattened arc may stray from the arc. */
const ARC_TOLERANCE = 0.25;
/** The widest step along any arc, so a small circle is still round. */
const ARC_MAX_STEP = Math.PI / 6;
/** Below this, two points are the same point. */
const EPS = 1e-6;

/** Segments to flatten an arc of radius `r` sweeping `sweep` radians into:
 *  enough that each chord deviates less than a quarter pixel from the arc,
 *  and no step wider than 30 degrees; never fewer than 2. */
export function arcSegments(r: number, sweep: number): number {
  const s = Math.abs(sweep);
  if (!(r > 0) || !(s > 0)) return 2;
  let step = ARC_MAX_STEP;
  if (r > ARC_TOLERANCE) {
    // A chord over an angle `step` sits r * (1 - cos(step / 2)) inside the arc.
    const fit = 2 * Math.acos(1 - ARC_TOLERANCE / r);
    if (fit < step) step = fit;
  }
  let n = Math.floor(s / step) + 1;
  if (n < 2) n = 2;
  if (n > 4096) n = 4096;
  return n;
}

function cross(ax: number, ay: number, bx: number, by: number): number { return ax * by - ay * bx; }

/** Twice the signed area of a closed polygon of x,y pairs. */
function area2(p: number[]): number {
  let a = 0;
  const n = p.length / 2;
  for (let i = 0; i < n; i++) {
    const j = i + 1 < n ? i + 1 : 0;
    a += p[2 * i]! * p[2 * j + 1]! - p[2 * j]! * p[2 * i + 1]!;
  }
  return a;
}

/** The points of an outline with repeats dropped, including a last point
 *  that only closes it again. */
function cleanLoop(p: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < p.length; i += 2) {
    const x = p[i]!, y = p[i + 1]!;
    const k = out.length;
    if (k >= 2 && Math.abs(out[k - 2]! - x) < EPS && Math.abs(out[k - 1]! - y) < EPS) continue;
    out.push(x, y);
  }
  while (out.length >= 6 && Math.abs(out[0]! - out[out.length - 2]!) < EPS &&
         Math.abs(out[1]! - out[out.length - 1]!) < EPS) {
    out.splice(out.length - 2, 2);
  }
  return out;
}

function triangle(out: number[], ax: number, ay: number, ac: number, bx: number, by: number, bc: number,
                  cx: number, cy: number, cc: number): void {
  out.push(ax, ay, ac, bx, by, bc, cx, cy, cc);
}

/** Whether (px, py) lies inside or on the triangle a, b, c of either winding. */
function inTriangle(px: number, py: number, ax: number, ay: number, bx: number, by: number,
                    cx: number, cy: number): boolean {
  const d1 = cross(bx - ax, by - ay, px - ax, py - ay);
  const d2 = cross(cx - bx, cy - by, px - bx, py - by);
  const d3 = cross(ax - cx, ay - cy, px - cx, py - cy);
  const neg = d1 < -EPS || d2 < -EPS || d3 < -EPS;
  const pos = d1 > EPS || d2 > EPS || d3 > EPS;
  return !(neg && pos);
}

/** Fully covered triangles for a simple polygon wound `sign` (the sign of
 *  its area), by ear clipping; a fan when it is convex. A polygon that is
 *  not simple still ends: what no ear can be cut from is fanned. */
function earClip(p: number[], sign: number, out: number[]): void {
  const n = p.length / 2;
  const idx: number[] = [];
  for (let i = 0; i < n; i++) idx.push(i);
  const turn = (a: number, b: number, c: number): number =>
    sign * cross(p[2 * b]! - p[2 * a]!, p[2 * b + 1]! - p[2 * a + 1]!,
                 p[2 * c]! - p[2 * b]!, p[2 * c + 1]! - p[2 * b + 1]!);

  let convex = true;
  for (let i = 0; i < n && convex; i++) {
    if (turn(idx[(i + n - 1) % n]!, i, (i + 1) % n) < -EPS) convex = false;
  }
  if (convex) {
    for (let i = 1; i + 1 < n; i++) {
      triangle(out, p[0]!, p[1]!, 1, p[2 * i]!, p[2 * i + 1]!, 1, p[2 * i + 2]!, p[2 * i + 3]!, 1);
    }
    return;
  }

  let misses = 0;
  let i = 0;
  while (idx.length > 3) {
    const m = idx.length;
    if (i >= m) i = 0;
    const a = idx[(i + m - 1) % m]!, b = idx[i]!, c = idx[(i + 1) % m]!;
    const t = turn(a, b, c);
    if (Math.abs(t) <= EPS) {
      // A point on a straight run, or a spike of no width: no area to cut.
      idx.splice(i, 1);
      misses = 0;
      continue;
    }
    let ear = t > 0;
    if (ear) {
      const ax = p[2 * a]!, ay = p[2 * a + 1]!, bx = p[2 * b]!, by = p[2 * b + 1]!;
      const cx = p[2 * c]!, cy = p[2 * c + 1]!;
      for (let k = 0; k < m && ear; k++) {
        const v = idx[k]!;
        if (v === a || v === b || v === c) continue;
        const vx = p[2 * v]!, vy = p[2 * v + 1]!;
        // A vertex standing on one of the triangle's own corners is the
        // other side of a seam, not something inside it.
        if ((Math.abs(vx - ax) < EPS && Math.abs(vy - ay) < EPS) ||
            (Math.abs(vx - bx) < EPS && Math.abs(vy - by) < EPS) ||
            (Math.abs(vx - cx) < EPS && Math.abs(vy - cy) < EPS)) continue;
        if (inTriangle(vx, vy, ax, ay, bx, by, cx, cy)) ear = false;
      }
    }
    if (ear) {
      triangle(out, p[2 * a]!, p[2 * a + 1]!, 1, p[2 * b]!, p[2 * b + 1]!, 1, p[2 * c]!, p[2 * c + 1]!, 1);
      idx.splice(i, 1);
      misses = 0;
      if (i > 0) i--;
      continue;
    }
    i++;
    misses++;
    if (misses > m) {
      // Not a simple polygon: fan what is left rather than loop forever.
      for (let k = 1; k + 1 < m; k++) {
        const u = idx[0]!, v = idx[k]!, w = idx[k + 1]!;
        triangle(out, p[2 * u]!, p[2 * u + 1]!, 1, p[2 * v]!, p[2 * v + 1]!, 1, p[2 * w]!, p[2 * w + 1]!, 1);
      }
      return;
    }
  }
  if (idx.length === 3) {
    const a = idx[0]!, b = idx[1]!, c = idx[2]!;
    triangle(out, p[2 * a]!, p[2 * a + 1]!, 1, p[2 * b]!, p[2 * b + 1]!, 1, p[2 * c]!, p[2 * c + 1]!, 1);
  }
}

/** The ramp along a closed outline that antialiases it: from `inner` inside
 *  the outline, at coverage `peak`, to `outer` outside it, at none, so a
 *  pixel is covered about as much as the shape overlaps it. `sign` says
 *  which side the shape is on: the sign of the outline's area when the shape
 *  is inside it. A corner gets a fan around it on the side it points to and
 *  the point where the two edges' ramps meet on the other, so ramps neither
 *  gap nor overlap. Appends to `out` and returns the ramp's inner edge, what
 *  the shape's solid body fills; with `inner` 0 that is the outline itself.
 *  Returns null, appending nothing, when the shape is too thin to keep a
 *  body `inner` in from its outline. */
function ramp(p: number[], sign: number, inner: number, outer: number, peak: number,
              out: number[]): number[] | null {
  const n = p.length / 2;
  if (n < 2) return null;
  // Outward normals of each edge, i to i+1.
  const nx: number[] = [];
  const ny: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = i + 1 < n ? i + 1 : 0;
    const dx = p[2 * j]! - p[2 * i]!, dy = p[2 * j + 1]! - p[2 * i + 1]!;
    const len = Math.sqrt(dx * dx + dy * dy);
    nx.push(len > 0 ? sign * dy / len : 0);
    ny.push(len > 0 ? -sign * dx / len : 0);
  }
  // At each vertex, where the incoming edge's ramp ends and the outgoing
  // one's starts, on the inner and the outer side; the corner's own
  // triangles; and the inner edge, walked in order.
  const inEX: number[] = [], inEY: number[] = [], inSX: number[] = [], inSY: number[] = [];
  const outEX: number[] = [], outEY: number[] = [], outSX: number[] = [], outSY: number[] = [];
  const corners: number[] = [];
  const edge: number[] = [];
  for (let i = 0; i < n; i++) {
    const h = i > 0 ? i - 1 : n - 1;
    const px = p[2 * i]!, py = p[2 * i + 1]!;
    const ax = nx[h]!, ay = ny[h]!, bx = nx[i]!, by = ny[i]!;
    // Normals turn the way the outline does; turning with the winding is a
    // corner that points away from the shape.
    const c = cross(ax, ay, bx, by);
    const turn = sign * c;
    const dot = ax * bx + ay * by;
    const mx = ax + bx, my = ay + by;
    const ml2 = mx * mx + my * my;
    const phi = Math.atan2(c, dot);
    let k = Math.ceil(Math.abs(phi) / ARC_MAX_STEP);
    if (k < 1) k = 1;
    if (turn > EPS) {
      // Pointing out: the outer side rounds the corner, the inner side is
      // where the two edges' inner lines cross.
      let qx = px, qy = py;
      if (inner > 0) {
        if (ml2 < 1e-4) return null;
        qx = px - mx * 2 * inner / ml2;
        qy = py - my * 2 * inner / ml2;
      }
      inEX.push(qx); inEY.push(qy); inSX.push(qx); inSY.push(qy);
      edge.push(qx, qy);
      outEX.push(px + ax * outer); outEY.push(py + ay * outer);
      outSX.push(px + bx * outer); outSY.push(py + by * outer);
      let ux = ax, uy = ay;
      for (let s = 1; s <= k; s++) {
        const cs = Math.cos(phi * s / k), sn = Math.sin(phi * s / k);
        const vx = s === k ? bx : ax * cs - ay * sn;
        const vy = s === k ? by : ax * sn + ay * cs;
        triangle(corners, qx, qy, peak, px + ux * outer, py + uy * outer, 0, px + vx * outer, py + vy * outer, 0);
        ux = vx; uy = vy;
      }
    } else if (turn < -EPS || dot < 0) {
      // Pointing in: the inner side rounds the corner, the outer side is
      // where the two edges' outer lines cross. One that doubles straight
      // back keeps each ramp on its own edge.
      let ox = px + ax * outer, oy = py + ay * outer, o2x = px + bx * outer, o2y = py + by * outer;
      if (ml2 >= 1e-4) {
        let f = 2 * outer / ml2;
        // A very sharp corner would put it far away; keep it close.
        const ml = Math.sqrt(ml2);
        if (f * ml > 4 * outer) f = 4 * outer / ml;
        ox = px + mx * f; oy = py + my * f; o2x = ox; o2y = oy;
      }
      outEX.push(ox); outEY.push(oy); outSX.push(o2x); outSY.push(o2y);
      inEX.push(px - ax * inner); inEY.push(py - ay * inner);
      inSX.push(px - bx * inner); inSY.push(py - by * inner);
      if (inner > 0) {
        let ux = -ax, uy = -ay;
        edge.push(px + ux * inner, py + uy * inner);
        for (let s = 1; s <= k; s++) {
          const cs = Math.cos(phi * s / k), sn = Math.sin(phi * s / k);
          const vx = s === k ? -bx : -(ax * cs - ay * sn);
          const vy = s === k ? -by : -(ax * sn + ay * cs);
          triangle(corners, ox, oy, 0, px + ux * inner, py + uy * inner, peak, px + vx * inner, py + vy * inner, peak);
          edge.push(px + vx * inner, py + vy * inner);
          ux = vx; uy = vy;
        }
      } else {
        edge.push(px, py);
      }
    } else {
      // Straight on.
      inEX.push(px - bx * inner); inEY.push(py - by * inner);
      inSX.push(px - bx * inner); inSY.push(py - by * inner);
      edge.push(px - bx * inner, py - by * inner);
      outEX.push(px + bx * outer); outEY.push(py + by * outer);
      outSX.push(px + bx * outer); outSY.push(py + by * outer);
    }
  }
  if (inner > 0) {
    // The inner edge must run the way the outline does, all round: an edge
    // that turned back means the body has folded over itself.
    for (let i = 0; i < n; i++) {
      const j = i + 1 < n ? i + 1 : 0;
      const ex = inEX[j]! - inSX[i]!, ey = inEY[j]! - inSY[i]!;
      if (ex * (p[2 * j]! - p[2 * i]!) + ey * (p[2 * j + 1]! - p[2 * i + 1]!) <= 0) return null;
    }
    if (sign * area2(edge) <= EPS) return null;
  }
  for (let i = 0; i < n; i++) {
    const j = i + 1 < n ? i + 1 : 0;
    triangle(out, inSX[i]!, inSY[i]!, peak, inEX[j]!, inEY[j]!, peak, outEX[j]!, outEY[j]!, 0);
    triangle(out, inSX[i]!, inSY[i]!, peak, outEX[j]!, outEY[j]!, 0, outSX[i]!, outSY[i]!, 0);
  }
  for (let i = 0; i < corners.length; i++) out.push(corners[i]!);
  return edge;
}

/** Triangles filling a simple polygon given as x,y pairs, as x,y,coverage
 *  triples. The body, half a pixel in from the outline, is fully covered,
 *  and a ramp a pixel wide fades from it to nothing half a pixel outside,
 *  the way mu_image_draw_round smooths a rounded image. A shape too thin to
 *  keep such a body is filled whole with the ramp outside it instead. Either
 *  winding. */
export function fillTriangles(poly: number[]): number[] {
  const out: number[] = [];
  const p = cleanLoop(poly);
  if (p.length < 6) return out;
  const a = area2(p);
  if (Math.abs(a) < EPS) return out;
  const sign = a > 0 ? 1 : -1;
  const body = ramp(p, sign, FRINGE, FRINGE, 1, out);
  if (body !== null) {
    earClip(cleanLoop(body), sign, out);
    return out;
  }
  earClip(p, sign, out);
  ramp(p, sign, 0, FRINGE, 1, out);
  return out;
}

/** The points of an arc around (cx, cy) from angle `from` turning `sweep`
 *  radians, both ends included, appended to `out`. */
function arcPoints(out: number[], cx: number, cy: number, r: number, from: number, sweep: number): void {
  const n = arcSegments(r, sweep);
  for (let i = 1; i < n; i++) {
    const a = from + sweep * i / n;
    out.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
}

/** Triangles for a line of `width` along `points` (x,y pairs), closed back to
 *  its start or not, as x,y,coverage triples. Its body is half a pixel in
 *  from each side and end and a ramp a pixel wide fades it out, as a fill's
 *  does; a line under a pixel wide is a thin body at its width's coverage.
 *  Segments are quads; where the line bends, the inside of the bend is cut
 *  where the two edges meet and the outside is rounded with a fan, so every
 *  part is covered once. `cap` ends an open line square at its ends or with
 *  a half circle. A line whose last point is its first is drawn closed. */
export function strokeTriangles(points: number[], closed: boolean, width: number,
                                cap: "butt" | "round"): number[] {
  const out: number[] = [];
  if (!(width > 0)) return out;
  // The body's half width, and its coverage.
  const hw = width > 1 ? width / 2 - FRINGE : 0.005;
  const peak = width >= 1 ? 1 : width;
  const p: number[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const k = p.length;
    if (k >= 2 && Math.abs(p[k - 2]! - points[i]!) < EPS && Math.abs(p[k - 1]! - points[i + 1]!) < EPS) continue;
    p.push(points[i]!, points[i + 1]!);
  }
  let shut = closed;
  if (p.length >= 6 && Math.abs(p[0]! - p[p.length - 2]!) < EPS && Math.abs(p[1]! - p[p.length - 1]!) < EPS) {
    p.splice(p.length - 2, 2);
    shut = true;
  }
  const n = p.length / 2;
  if (n < 2) return out;
  if (n < 3) shut = false;
  const segs = shut ? n : n - 1;

  // Each segment's direction, normal (its left, +) and length.
  const dx: number[] = [], dy: number[] = [], len: number[] = [];
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    const ex = p[2 * j]! - p[2 * i]!, ey = p[2 * j + 1]! - p[2 * i + 1]!;
    const l = Math.sqrt(ex * ex + ey * ey);
    dx.push(ex / l); dy.push(ey / l); len.push(l);
  }
  if (!shut && cap === "butt") {
    // A square end stops half a pixel short too; its ramp reaches past it.
    const last = segs - 1;
    const c0 = len[0]! / 4 < FRINGE ? len[0]! / 4 : FRINGE;
    const c1 = len[last]! / 4 < FRINGE ? len[last]! / 4 : FRINGE;
    p[0] = p[0]! + dx[0]! * c0; p[1] = p[1]! + dy[0]! * c0;
    p[2 * n - 2] = p[2 * n - 2]! - dx[last]! * c1; p[2 * n - 1] = p[2 * n - 1]! - dy[last]! * c1;
    len[0] = len[0]! - c0;
    len[last] = len[last]! - c1;
  }

  // At each vertex: where the incoming segment's quad ends and the outgoing
  // one's starts, on the + side (L) and the - side (R). Outlines of each side
  // are collected for the fringe as they go.
  const linX: number[] = [], linY: number[] = [], loutX: number[] = [], loutY: number[] = [];
  const rinX: number[] = [], rinY: number[] = [], routX: number[] = [], routY: number[] = [];
  const leftLine: number[][] = [];
  const rightLine: number[][] = [];
  for (let i = 0; i < n; i++) {
    const px = p[2 * i]!, py = p[2 * i + 1]!;
    const hasIn = shut || i > 0;
    const hasOut = shut || i < n - 1;
    const a = hasIn ? (i > 0 ? i - 1 : segs - 1) : i;
    const b = hasOut ? i : i - 1;
    const anx = -dy[a]!, any = dx[a]!, bnx = -dy[b]!, bny = dx[b]!;
    const left: number[] = [];
    const right: number[] = [];
    const c = cross(dx[a]!, dy[a]!, dx[b]!, dy[b]!);
    const d = dx[a]! * dx[b]! + dy[a]! * dy[b]!;
    if (!hasIn || !hasOut || (Math.abs(c) < EPS && d > 0)) {
      // An end, or a straight run: the quads meet square across the line.
      const ux = hasIn ? anx : bnx, uy = hasIn ? any : bny;
      linX.push(px + ux * hw); linY.push(py + uy * hw); loutX.push(px + ux * hw); loutY.push(py + uy * hw);
      rinX.push(px - ux * hw); rinY.push(py - uy * hw); routX.push(px - ux * hw); routY.push(py - uy * hw);
      left.push(px + ux * hw, py + uy * hw);
      right.push(px - ux * hw, py - uy * hw);
      leftLine.push(left);
      rightLine.push(right);
      continue;
    }
    const angle = Math.atan2(Math.abs(c), d);
    const inner = c > 0 ? 1 : -1;
    // The inner side's edges meet `cut` back along each segment.
    const cut = hw * Math.tan(angle / 2);
    const sx = anx + bnx, sy = any + bny;
    const s2 = sx * sx + sy * sy;
    const miter = angle < Math.PI - 1e-3 && s2 > 1e-6 && cut <= len[a]! / 2 && cut <= len[b]! / 2;
    const mx = px + inner * sx * hw * 2 / (s2 > 1e-6 ? s2 : 1);
    const my = py + inner * sy * hw * 2 / (s2 > 1e-6 ? s2 : 1);
    // The outer side: the incoming quad's corner, the fan, the outgoing one's.
    const oinX = px - inner * anx * hw, oinY = py - inner * any * hw;
    const ooutX = px - inner * bnx * hw, ooutY = py - inner * bny * hw;
    const fan: number[] = [oinX, oinY];
    arcPoints(fan, px, py, hw, Math.atan2(oinY - py, oinX - px), (c > 0 ? 1 : -1) * angle);
    fan.push(ooutX, ooutY);
    for (let k = 0; k + 3 < fan.length; k += 2) {
      triangle(out, px, py, peak, fan[k]!, fan[k + 1]!, peak, fan[k + 2]!, fan[k + 3]!, peak);
    }
    const inA = miter ? mx : px + inner * anx * hw, inAY = miter ? my : py + inner * any * hw;
    const inB = miter ? mx : px + inner * bnx * hw, inBY = miter ? my : py + inner * bny * hw;
    if (miter) {
      // Between the quads' ends and the fan: two triangles meeting at p.
      triangle(out, mx, my, peak, oinX, oinY, peak, px, py, peak);
      triangle(out, mx, my, peak, px, py, peak, ooutX, ooutY, peak);
    }
    const innerPts: number[] = miter ? [mx, my] : [inA, inAY, inB, inBY];
    if (inner > 0) {
      linX.push(inA); linY.push(inAY); loutX.push(inB); loutY.push(inBY);
      rinX.push(oinX); rinY.push(oinY); routX.push(ooutX); routY.push(ooutY);
      for (let k = 0; k < innerPts.length; k++) left.push(innerPts[k]!);
      for (let k = 0; k < fan.length; k++) right.push(fan[k]!);
    } else {
      rinX.push(inA); rinY.push(inAY); routX.push(inB); routY.push(inBY);
      linX.push(oinX); linY.push(oinY); loutX.push(ooutX); loutY.push(ooutY);
      for (let k = 0; k < innerPts.length; k++) right.push(innerPts[k]!);
      for (let k = 0; k < fan.length; k++) left.push(fan[k]!);
    }
    leftLine.push(left);
    rightLine.push(right);
  }

  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % n;
    triangle(out, loutX[i]!, loutY[i]!, peak, routX[i]!, routY[i]!, peak, rinX[j]!, rinY[j]!, peak);
    triangle(out, loutX[i]!, loutY[i]!, peak, rinX[j]!, rinY[j]!, peak, linX[j]!, linY[j]!, peak);
  }

  if (shut) {
    // Two outlines, one along each side. The one enclosing more area has
    // the line inside it; the other encloses the hole the line goes round.
    const l: number[] = [];
    const r: number[] = [];
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < leftLine[i]!.length; k++) l.push(leftLine[i]![k]!);
      for (let k = 0; k < rightLine[i]!.length; k++) r.push(rightLine[i]![k]!);
    }
    const lc = cleanLoop(l), rc = cleanLoop(r);
    const la = area2(lc), ra = area2(rc);
    const outer = Math.abs(la) >= Math.abs(ra) ? lc : rc;
    const hole = outer === lc ? rc : lc;
    const oa = outer === lc ? la : ra, ha = outer === lc ? ra : la;
    if (Math.abs(oa) > EPS) ramp(outer, oa > 0 ? 1 : -1, 0, 2 * FRINGE, peak, out);
    if (Math.abs(ha) > EPS) ramp(hole, ha > 0 ? -1 : 1, 0, 2 * FRINGE, peak, out);
    return out;
  }

  // One outline round the whole line: up the + side, round the end, back
  // down the - side, round the start. The line is inside it.
  const loop: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < leftLine[i]!.length; k++) loop.push(leftLine[i]![k]!);
  }
  const ends = [n - 1, 0];
  for (let e = 0; e < 2; e++) {
    const v = ends[e]!;
    const sg = e === 0 ? n - 2 : 0;
    // The end's own direction: forwards at the end, backwards at the start.
    const fx = e === 0 ? dx[sg]! : -dx[sg]!, fy = e === 0 ? dy[sg]! : -dy[sg]!;
    const px = p[2 * v]!, py = p[2 * v + 1]!;
    if (cap === "round") {
      // A half circle from the side just walked, through the end, to the
      // other side.
      const capPts: number[] = [];
      const startAngle = Math.atan2(fx, -fy);
      capPts.push(px + Math.cos(startAngle) * hw, py + Math.sin(startAngle) * hw);
      arcPoints(capPts, px, py, hw, startAngle, -Math.PI);
      capPts.push(px + Math.cos(startAngle - Math.PI) * hw, py + Math.sin(startAngle - Math.PI) * hw);
      for (let k = 0; k + 3 < capPts.length; k += 2) {
        triangle(out, px, py, peak, capPts[k]!, capPts[k + 1]!, peak, capPts[k + 2]!, capPts[k + 3]!, peak);
      }
      for (let k = 2; k + 3 < capPts.length; k += 2) loop.push(capPts[k]!, capPts[k + 1]!);
    }
    if (e === 0) {
      for (let i = n - 1; i >= 0; i--) {
        const rl = rightLine[i]!;
        for (let k = rl.length - 2; k >= 0; k -= 2) loop.push(rl[k]!, rl[k + 1]!);
      }
    }
  }
  const lp = cleanLoop(loop);
  const la = area2(lp);
  if (Math.abs(la) > EPS) ramp(lp, la > 0 ? 1 : -1, 0, 2 * FRINGE, peak, out);
  return out;
}

/** How `fillText` places its text against the point it is given. */
export type TextOptions = {
  size: number;
  bold?: boolean;
  color: string;
  align?: "left" | "center" | "right";
  baseline?: "top" | "middle" | "alphabetic";
};

/** The pen a <canvas>'s `draw` gets. Coordinates are the canvas's own
 *  logical pixels from its top left; Mullion scales for the display. Colours
 *  are style colours: "#rgb", "#rrggbb" or "#rrggbbaa". */
export class Graphics {
  /** The window drawn into, where the canvas's origin is in it, and the
   *  opacity the canvas is painted at. */
  win: number;
  originX: number;
  originY: number;
  alpha: number;
  private subpaths: number[][] = [];
  private shut: boolean[] = [];

  constructor(win: number, originX: number, originY: number, alpha: number) {
    this.win = win;
    this.originX = originX;
    this.originY = originY;
    this.alpha = alpha;
  }

  /** Forget the path drawn so far. */
  beginPath(): void {
    this.subpaths = [];
    this.shut = [];
  }

  /** Start a new piece of the path at (x, y). */
  moveTo(x: number, y: number): void {
    this.subpaths.push([x, y]);
    this.shut.push(false);
  }

  /** A straight line from the path's last point to (x, y). */
  lineTo(x: number, y: number): void {
    if (this.subpaths.length === 0) { this.moveTo(x, y); return; }
    this.subpaths[this.subpaths.length - 1]!.push(x, y);
  }

  /** An arc of the circle around (cx, cy) with radius `r`, from angle
   *  `start` to `end` in radians, clockwise on screen unless
   *  `counterclockwise`, joined to the path's last point by a line, as a
   *  2D canvas does. A sweep of a whole turn or more is a full circle. */
  arc(cx: number, cy: number, r: number, start: number, end: number, counterclockwise: boolean = false): void {
    const rad = r > 0 ? r : 0;
    const full = 2 * Math.PI;
    let sweep: number;
    if (!counterclockwise) {
      const d = end - start;
      sweep = d >= full ? full : ((d % full) + full) % full;
    } else {
      const d = start - end;
      sweep = d >= full ? -full : -(((d % full) + full) % full);
    }
    const sx = cx + rad * Math.cos(start), sy = cy + rad * Math.sin(start);
    if (this.subpaths.length === 0) this.moveTo(sx, sy);
    else this.lineTo(sx, sy);
    if (rad === 0 || sweep === 0) return;
    const path = this.subpaths[this.subpaths.length - 1]!;
    arcPoints(path, cx, cy, rad, start, sweep);
    path.push(cx + rad * Math.cos(start + sweep), cy + rad * Math.sin(start + sweep));
  }

  /** Close the current piece back to its first point; what follows starts
   *  there. */
  closePath(): void {
    if (this.subpaths.length === 0) return;
    const last = this.subpaths[this.subpaths.length - 1]!;
    this.shut[this.shut.length - 1] = true;
    this.moveTo(last[0]!, last[1]!);
  }

  /** Fill each piece of the path as a polygon. */
  fill(color: string): void {
    const tris: number[] = [];
    for (let i = 0; i < this.subpaths.length; i++) {
      const piece = this.subpaths[i]!;
      if (piece.length < 6) continue;
      const t = fillTriangles(piece);
      for (let k = 0; k < t.length; k++) tris.push(t[k]!);
    }
    this.emit(tris, color);
  }

  /** Draw along the path with a line `width` wide. */
  stroke(color: string, width: number, cap: "butt" | "round" = "butt"): void {
    const tris: number[] = [];
    for (let i = 0; i < this.subpaths.length; i++) {
      const piece = this.subpaths[i]!;
      if (piece.length < 4) continue;
      const t = strokeTriangles(piece, this.shut[i]!, width, cap);
      for (let k = 0; k < t.length; k++) tris.push(t[k]!);
    }
    this.emit(tris, color);
  }

  /** Text in Mullion's fonts, placed against (x, y) by `align` (left by
   *  default) and `baseline` (alphabetic by default). */
  fillText(text: string, x: number, y: number, opts: TextOptions): void {
    if (text.length === 0) return;
    const bold = opts.bold === true;
    const c = hexColor(opts.color);
    const a = Math.round(c.a * this.alpha);
    if (a <= 0) return;
    let tx = x;
    const align = opts.align ?? "left";
    if (align === "center") tx -= width(opts.size, bold, text) / 2;
    else if (align === "right") tx -= width(opts.size, bold, text);
    let ty = y;
    const baseline = opts.baseline ?? "alphabetic";
    if (baseline === "middle") ty -= lineHeight(opts.size, bold) / 2;
    else if (baseline === "alphabetic") ty -= ascent(opts.size, bold);
    drawText(this.win, get(opts.size, bold), Math.round(this.originX + tx), Math.round(this.originY + ty),
             text, c.r, c.g, c.b, a);
  }

  private emit(tris: number[], color: string): void {
    if (tris.length < 9) return;
    const c = hexColor(color);
    const a = Math.round(c.a * this.alpha);
    if (a <= 0) return;
    // A triangle with a coordinate or coverage that is not a finite number
    // (a NaN or an Infinity from the app's arithmetic) is left out whole, so
    // the renderer never sees it.
    const keep: number[] = [];
    for (let t = 0; t + 8 < tris.length; t += 9) {
      let finite = true;
      for (let k = 0; k < 9; k++) if (!Number.isFinite(tris[t + k]!)) { finite = false; break; }
      if (finite) keep.push(t);
    }
    if (keep.length === 0) return;
    const f = new Float32Array(keep.length * 9);
    let o = 0;
    for (let j = 0; j < keep.length; j++) {
      const t = keep[j]!;
      for (let v = 0; v < 9; v += 3) {
        f[o] = tris[t + v]! + this.originX;
        f[o + 1] = tris[t + v + 1]! + this.originY;
        f[o + 2] = tris[t + v + 2]!;
        o += 3;
      }
    }
    drawTriangles(this.win, new Uint8Array(f.buffer), c.r, c.g, c.b, a);
  }
}
