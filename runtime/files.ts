// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Choosing files, and receiving the ones dropped on a window.
//
// The chooser is the desktop's own. SDL asks the XDG portal over D-Bus, so
// under a Wayland compositor the user sees the chooser the compositor vouches
// for, and the app learns nothing but the paths that were approved. The call
// returns at once; the answer arrives as events on the ordinary loop, which is
// what lets a button handler open a chooser without stalling rendering or
// input, and what keeps the window painting while the chooser is up.

import { DIALOG_FOLDER, DIALOG_OPEN, DIALOG_SAVE, dialogOpen, dialogResolve, openPath, openUrl } from "./native.js";

export class FileFilter {
  name: string = "";
  /** Extensions without the dot -- ["png", "jpg"] -- or ["*"] for everything. */
  extensions: string[] = [];
}

export function filter(name: string, extensions: string[]): FileFilter {
  const f = new FileFilter();
  f.name = name;
  f.extensions = extensions;
  return f;
}

export class ChooseOptions {
  multiple: boolean = false;
  filters: FileFilter[] = [];
  /** Folder (or file) the chooser opens at. Empty leaves it to the desktop,
   *  which usually remembers where the user last looked. */
  folder: string = "";
}

/** paths is what the user approved, in the order chosen. Cancel is an empty
 *  list with an empty error -- it is not a failure and is reported as none.
 *  A non-empty error means the desktop could not ask: no portal and no
 *  fallback chooser, or the request never left the process. */
export type Chosen = (paths: string[], error: string) => void;

class Pending {
  req: number = 0;
  paths: string[] = [];
  /** What the platform counted as done: paths for a chooser, 1 for an open. */
  count: number = 0;
  error: string = "";
  done: Chosen;
  constructor(done: Chosen) { this.done = done; }
}

const inflight: Pending[] = [];
// Requests that failed before reaching the platform. They answer on the next
// turn of the loop rather than from inside chooseFiles, so a handler sees the
// same asynchronous shape whether or not the chooser opened.
const failed: Pending[] = [];
let frontWin = 0;

/** The window a chooser is modal for and returns focus to: the last one to
 *  gain focus, which the loop reports here. */
export function setFrontWindow(win: number): void { frontWin = win; }

export class SaveOptions {
  /** Filename to suggest -- the name the attachment arrived with, usually. */
  name: string = "";
  /** Folder the chooser opens in. Empty means the home directory when a name
   *  is suggested, otherwise wherever the desktop last looked. */
  folder: string = "";
  filters: FileFilter[] = [];
}

/** The approved destination, or "" when the user cancelled. As with choosing,
 *  a non-empty error means the desktop could not ask. */
export type Saved = (path: string, error: string) => void;

function spec(filters: FileFilter[]): string {
  let out = "";
  for (let i = 0; i < filters.length; i++) {
    const f = filters[i]!;
    if (i > 0) out += "|";
    out += f.name + ":" + (f.extensions.length === 0 ? "*" : f.extensions.join(";"));
  }
  return out;
}

function begin(mode: number, multiple: boolean, filters: string, location: string, done: Chosen): void {
  const p = new Pending(done);
  if (frontWin === 0) {
    p.error = "no window to attach the chooser to";
    failed.push(p);
    return;
  }
  const req = dialogOpen(frontWin, mode, multiple, filters, location);
  if (req < 0) {
    p.error = req === -3 ? "too many choosers open at once" : "the file chooser is unavailable";
    failed.push(p);
    return;
  }
  p.req = req;
  inflight.push(p);
}

export function chooseFiles(opts: ChooseOptions, done: Chosen): void {
  begin(DIALOG_OPEN, opts.multiple, spec(opts.filters), opts.folder, done);
}

/** Ask where to save a file. The desktop's chooser handles the overwrite
 *  question; what comes back is one approved path, or "" on cancel. Nothing is
 *  written -- the app owns the bytes and copies them where it was told. */
export function saveFile(opts: SaveOptions, done: Saved): void {
  let location = opts.folder;
  if (opts.name.length > 0) {
    // A bare name would be resolved against the working directory, which is
    // nowhere a user thinks of; the home directory is the honest default.
    let folder = opts.folder;
    if (folder.length === 0) {
      const home = process.env["HOME"];
      folder = home === undefined ? "" : home;
    }
    location = folder.length === 0 ? opts.name : folder + "/" + opts.name;
  }
  begin(DIALOG_SAVE, false, spec(opts.filters), location,
        (paths: string[], error: string) => { done(paths.length === 0 ? "" : paths[0]!, error); });
}

/** Ask for folders rather than files. Filters do not apply; `multiple` does. */
export function chooseFolder(opts: ChooseOptions, done: Chosen): void {
  begin(DIALOG_FOLDER, opts.multiple, "", opts.folder, done);
}

/** Whether the desktop did it. Not doing it is two different things: `opened`
 *  false with an empty error is the user backing out of an app chooser; a
 *  non-empty error is the desktop being unable to. */
export type Opened = (opened: boolean, error: string) => void;

function launch(path: string, reveal: boolean, done: Opened): void {
  const p = new Pending((paths: string[], error: string) => { /* replaced below */ });
  p.done = (paths: string[], error: string) => { done(paths.length >= 0 && p.count > 0, error); };
  if (path.length === 0 || path.charAt(0) !== "/") {
    // Only local files already held by the app. A URL, a relative path or an
    // empty one is refused here rather than handed to the desktop.
    p.error = "not a local file path: " + path;
    failed.push(p);
    return;
  }
  if (frontWin === 0) {
    p.error = "no window to attach the request to";
    failed.push(p);
    return;
  }
  const req = openPath(frontWin, reveal, path);
  if (req < 0) {
    p.error = req === -5 ? "the file could not be opened: " + path
            : req === -3 ? "too many requests open at once" : "the desktop could not be asked";
    failed.push(p);
    return;
  }
  p.req = req;
  inflight.push(p);
}

/** Open a local file with whatever the desktop uses for it. Goes through the
 *  portal's OpenURI as a file descriptor, so a sandboxed desktop grants that
 *  one file and nothing else; with no portal, the desktop's own handler. */
export function openLocalFile(path: string, done: Opened): void { launch(path, false, done); }

/** Open a web link in the desktop's browser. Only http and https links of
 *  plain characters are passed on; a file:, another scheme or a link with
 *  spaces or control characters is refused with an error and never reaches
 *  the desktop. */
export function openWebLink(url: string, done: Opened): void {
  const p = new Pending((paths: string[], error: string) => { /* replaced below */ });
  p.done = (paths: string[], error: string) => { done(paths.length >= 0 && p.count > 0, error); };
  if (frontWin === 0) {
    p.error = "no window to attach the request to";
    failed.push(p);
    return;
  }
  const req = openUrl(frontWin, url);
  if (req < 0) {
    p.error = req === -5 ? "not a web link: " + url
            : req === -3 ? "too many requests open at once" : "the desktop could not be asked";
    failed.push(p);
    return;
  }
  p.req = req;
  inflight.push(p);
}

/** Show a local file in the file manager, selected. Portal only: there is no
 *  fallback for this that is not a shell. */
export function revealLocalFile(path: string, done: Opened): void { launch(path, true, done); }

/** Outstanding requests. Exposed so a test can wait for the chooser to close. */
export function pending(): number { return inflight.length; }

function take(req: number): Pending | null {
  for (let i = 0; i < inflight.length; i++) {
    if (inflight[i]!.req === req) return inflight[i]!;
  }
  return null;
}

/** One chosen path; the loop feeds these in from EV_PICK_FILE. */
export function pickFile(req: number, index: number, path: string): void {
  const p = take(req);
  if (p === null) return;
  // The platform numbers them; a path arriving out of order would be a bug in
  // the transport, and the order the user chose is part of the contract.
  if (index === p.paths.length) p.paths.push(path);
  else {
    // ScriptC supports splice's removal forms, but not insertion arguments.
    // Remove the tail, append this path, then restore the tail in order.
    const tail = p.paths.splice(index);
    p.paths.push(path);
    for (let i = 0; i < tail.length; i++) p.paths.push(tail[i]!);
  }
}

/** The request is over: count paths on success, zero on cancel, a negative
 *  status when the desktop could not ask. Fires the handler. */
export function pickDone(req: number, count: number, status: number, error: string): void {
  const p = take(req);
  if (p === null) return;
  inflight.splice(inflight.indexOf(p), 1);
  p.count = count;
  if (status < 0) {
    p.done([], error.length > 0 ? error : "the file chooser failed");
    return;
  }
  p.done(count === 0 ? [] : p.paths, "");
}

/** Test hook behind MULLION_DIALOG_TEST: answer the newest open request.
 *  `list` is newline-separated paths, empty for a cancel; a non-zero status
 *  reports `list` as the failure reason. */
export function resolveForTest(list: string, status: number): void {
  if (inflight.length === 0) throw new Error("mullion: no file chooser is open");
  const rc = dialogResolve(inflight[inflight.length - 1]!.req, list, status);
  if (rc < 0) throw new Error("mullion: file chooser resolve failed (" + String(rc) + ")");
}

/** Deliver the answers that never left the process. Returns whether any did. */
export function tick(): boolean {
  if (failed.length === 0) return false;
  const batch = failed.splice(0, failed.length);
  for (let i = 0; i < batch.length; i++) batch[i]!.done([], batch[i]!.error);
  return true;
}


// ------------------------------------------------------------------ drops

export type Dropped = (paths: string[], x: number, y: number) => void;

const dropHandlers: Dropped[] = [];
let dropping: string[] = [];
let dropOpen = false;
let dropX = 0;
let dropY = 0;

/** Hear about files dropped on any window. Paths arrive together, in the
 *  order dropped, with the window position of the drop. */
export function onDrop(handler: Dropped): void { dropHandlers.push(handler); }

export function dropBegin(): void { dropping = []; dropOpen = true; }

export function dropFile(x: number, y: number, path: string): void {
  if (!dropOpen) { dropping = []; dropOpen = true; }
  dropping.push(path);
  // The complete event carries no position on most backends; the last file's
  // is the drop point.
  dropX = x;
  dropY = y;
}

/** Fires the handlers once per drop. Returns whether anything was delivered. */
export function dropComplete(): boolean {
  if (!dropOpen) return false;
  const paths = dropping;
  dropping = [];
  dropOpen = false;
  if (paths.length === 0) return false;
  for (let i = 0; i < dropHandlers.length; i++) dropHandlers[i]!(paths, dropX, dropY);
  return true;
}
