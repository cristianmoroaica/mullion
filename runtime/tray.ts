// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Persistent desktop tray menus.
//
// SDL invokes tray callbacks outside scriptc's call-scoped FFI callback ABI,
// so native code turns them into ordinary Mullion events. This module owns the
// long-lived script callbacks and resolves those events back to their entries
// on the render thread.

import {
  check,
  decodeUtf8,
  trayCreate as nativeCreate,
  trayDestroy as nativeDestroy,
  trayEntryAdd as nativeEntryAdd,
  trayEntryByte as nativeEntryByte,
  trayEntryChecked as nativeEntryChecked,
  trayEntryClick as nativeEntryClick,
  trayEntryRemove as nativeEntryRemove,
  trayEntrySetChecked as nativeEntrySetChecked,
  trayEntrySetEnabled as nativeEntrySetEnabled,
  trayEntrySetLabel as nativeEntrySetLabel,
} from "./native.js";

export const TRAY_BUTTON = 0;
export const TRAY_CHECKBOX = 1;
export const TRAY_SEPARATOR = 2;

export type TrayCallback = (entry: TrayEntry) => void;

export class TrayEntry {
  handle: number;
  key: string;
  kind: number;
  label: string;
  enabled: boolean;
  checked: boolean;
  active: boolean = true;
  owner: Tray;
  callback: TrayCallback | null;

  constructor(owner: Tray, handle: number, key: string, kind: number, label: string,
              enabled: boolean, checked: boolean, callback: TrayCallback | null) {
    this.owner = owner;
    this.handle = handle;
    this.key = key;
    this.kind = kind;
    this.label = label;
    this.enabled = enabled;
    this.checked = checked;
    this.callback = callback;
  }

  setLabel(label: string): void {
    if (!this.active || this.kind === TRAY_SEPARATOR) return;
    nativeEntrySetLabel(this.handle, label);
    this.label = label;
  }

  setEnabled(enabled: boolean): void {
    if (!this.active || this.kind === TRAY_SEPARATOR) return;
    nativeEntrySetEnabled(this.handle, enabled);
    this.enabled = enabled;
  }

  setChecked(checked: boolean): void {
    if (!this.active || this.kind !== TRAY_CHECKBOX) return;
    nativeEntrySetChecked(this.handle, checked);
    this.checked = checked;
  }

  remove(): void {
    if (!this.active) return;
    nativeEntryRemove(this.handle);
    this.active = false;
    this.callback = null;
    this.owner.forget(this);
  }
}

export class Tray {
  handle: number;
  active: boolean = true;
  entries: TrayEntry[] = [];

  constructor(handle: number) { this.handle = handle; }

  private keyAvailable(key: string): boolean {
    if (key.length === 0) return false;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]!;
      if (entry.active && entry.key === key) return false;
    }
    return true;
  }

  private add(key: string, kind: number, label: string, enabled: boolean,
              checked: boolean, callback: TrayCallback | null): TrayEntry {
    if (!this.active) throw new Error("mullion: tray is disposed");
    if (!this.keyAvailable(key)) throw new Error("mullion: duplicate or empty tray key '" + key + "'");
    const handle = check(nativeEntryAdd(this.handle, kind, label, enabled, checked), "tray entry add");
    const entry = new TrayEntry(this, handle, key, kind, label, enabled, checked, callback);
    this.entries.push(entry);
    return entry;
  }

  addButton(key: string, label: string, callback: TrayCallback,
            enabled: boolean = true): TrayEntry {
    return this.add(key, TRAY_BUTTON, label, enabled, false, callback);
  }

  addCheckbox(key: string, label: string, checked: boolean, callback: TrayCallback,
              enabled: boolean = true): TrayEntry {
    return this.add(key, TRAY_CHECKBOX, label, enabled, checked, callback);
  }

  addSeparator(key: string): TrayEntry {
    return this.add(key, TRAY_SEPARATOR, "", true, false, null);
  }

  forget(entry: TrayEntry): void {
    for (let i = 0; i < this.entries.length; i++) {
      if (this.entries[i] === entry) {
        this.entries.splice(i, 1);
        return;
      }
    }
  }

  dispose(): void {
    if (!this.active) return;
    nativeDestroy(this.handle);
    this.active = false;
    for (let i = 0; i < this.entries.length; i++) {
      this.entries[i]!.active = false;
      this.entries[i]!.callback = null;
    }
    this.entries.splice(0, this.entries.length);
    forgetTray(this);
  }
}

const trays: Tray[] = [];

/** Create a tray, or return null when the current desktop has no tray host. */
export function createTray(iconPath: string, tooltip: string): Tray | null {
  const handle = nativeCreate(iconPath, tooltip);
  if (handle < 0) return null;
  const tray = new Tray(handle);
  trays.push(tray);
  return tray;
}

function forgetTray(tray: Tray): void {
  for (let i = 0; i < trays.length; i++) {
    if (trays[i] === tray) {
      trays.splice(i, 1);
      return;
    }
  }
}

export function count(): number { return trays.length; }

export function disposeAll(): void {
  while (trays.length > 0) trays[trays.length - 1]!.dispose();
}

/** Called by the application loop for EV_TRAY. */
export function dispatchClick(handle: number): boolean {
  for (let i = 0; i < trays.length; i++) {
    const tray = trays[i]!;
    for (let j = 0; j < tray.entries.length; j++) {
      const entry = tray.entries[j]!;
      if (!entry.active || entry.handle !== handle) continue;
      if (!entry.enabled || entry.kind === TRAY_SEPARATOR || entry.callback === null) return false;
      if (entry.kind === TRAY_CHECKBOX) entry.checked = nativeEntryChecked(entry.handle);
      // scriptc currently requires an indirect function field to be copied to
      // a local before invocation (mullion#20).
      const callback = entry.callback;
      callback(entry);
      return true;
    }
  }
  return false;
}

/** Queue a deterministic native click by application key. Available only when
 *  the process started with MULLION_TRAY_TEST. */
export function clickForTest(key: string): boolean {
  for (let i = 0; i < trays.length; i++) {
    const tray = trays[i]!;
    for (let j = 0; j < tray.entries.length; j++) {
      const entry = tray.entries[j]!;
      if (entry.active && entry.key === key) {
        nativeEntryClick(entry.handle);
        return true;
      }
    }
  }
  return false;
}

/** Native UTF-8 label readback, kept here for deterministic API tests. */
export function labelForTest(entry: TrayEntry): string {
  const bytes: number[] = [];
  for (let i = 0; ; i++) {
    const value = nativeEntryByte(entry.handle, i);
    if (value < 0) break;
    bytes.push(value);
  }
  return decodeUtf8(bytes);
}
