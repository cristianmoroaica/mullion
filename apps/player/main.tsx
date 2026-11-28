// SPDX-License-Identifier: MPL-2.0
// Copyright (c) 2026 Cristian Moroaica. This Source Code Form is subject to the
// terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not
// distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A player for one local file: the picture, a progress bar, play/pause, a
// second either way, the speed, and the clock. Audio files play the same way with no
// picture; a file that cannot play says why in the status line. Prints what
// happens so a driven run can be checked.

import { Config, run } from "../../runtime/app.js";
import { ENDED, FAILED, LOADING, PLAYING, Player, count, open } from "../../runtime/media.js";
import { loopingClipCount } from "../../runtime/elements.js";

const file = process.env["MULLION_MEDIA_FILE"] ?? "";
const waveformTest = process.env["MULLION_WAVEFORM_TEST"] !== undefined;
// MULLION_LOOP_TEST shows the file the way a GIF is shown instead, as a
// <video src> that plays by itself, with a button that hides it and one that
// prints how many clips and players are held. Its own player is opened on
// nothing, so it fails and stays out of the way.
const loopTest = process.env["MULLION_LOOP_TEST"] !== undefined;
let loopShown = true;
// A second clip, laid out below the bottom of the window: never on screen,
// so never decoded.
const offscreen = process.env["MULLION_LOOP_OFFSCREEN"] ?? "";
const player: Player = open(loopTest ? "" : file);
player.onReady = () => {
  console.log("ready " + String(Math.round(player.duration() * 1000)) + "ms " +
              String(player.width()) + "x" + String(player.height()));
};
player.onEnded = () => { console.log("ended"); };
player.onError = (reason: string) => { console.log("error: " + reason); };
if (waveformTest) {
  player.onWaveform = (peaks: number[]) => {
    let quiet = 0;
    let loud = 0;
    for (let i = 0; i < 8; i++) quiet = Math.max(quiet, peaks[i]!);
    for (let i = 12; i < peaks.length; i++) loud = Math.max(loud, peaks[i]!);
    console.log("waveform " + String(peaks.length) + " " + String(quiet) + " " + String(loud));
  };
  player.onWaveformError = (reason: string) => { console.log("waveform error: " + reason); };
  player.requestWaveform(20);
}

function clock(seconds: number): string {
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return String(m) + ":" + (s < 10 ? "0" : "") + String(s);
}

function toggle(): void {
  if (player.playing()) player.pause();
  else player.play();
}

const speeds = [1, 1.5, 2];
function speed(x: number): void {
  player.setRate(x);
  console.log("rate " + String(player.rate()));
}

function status(): string {
  const s = player.state();
  if (s === LOADING) return "opening " + file;
  if (s === FAILED) return "cannot play: " + player.error();
  if (!player.hasVideo()) return "audio only";
  return String(player.width()) + " x " + String(player.height()) + (s === ENDED ? " · finished" : "");
}

function renderLoop(): number {
  return (
    <box style={{ padding: 16, gap: 12, background: "#1c1c22" }}>
      {loopShown
        ? <video src={file} style={{ width: 320, height: 240, background: "#000000", fit: "contain" }} />
        : <box style={{ width: 320, height: 240, background: "#000000" }} />}
      <row style={{ gap: 10 }}>
        <button key="hide" onClick={() => { loopShown = false; }} style={{ width: 80, height: 32, radius: 6, align: "center", justify: "center",
                                                      background: "#2c2c36", color: "#ffffff" }}>Hide</button>
        <button key="report" onClick={() => {
          console.log("clips " + String(loopingClipCount()) + " players " + String(count()));
        }} style={{ width: 80, height: 32, radius: 6, align: "center", justify: "center",
                                                      background: "#2c2c36", color: "#ffffff" }}>Report</button>
      </row>
      <box style={{ height: 400 }} />
      <video src={offscreen} style={{ width: 320, height: 240, background: "#000000" }} />
    </box>
  );
}

function render(): number {
  if (loopTest) return renderLoop();
  const s = player.state();
  const label = s === PLAYING ? "Pause" : (s === ENDED ? "Replay" : "Play");
  const duration = player.duration();
  const at = player.currentTime();
  const filled = duration > 0 ? Math.round(320 * (at / duration)) : 0;
  return (
    <box style={{ padding: 16, gap: 12, background: "#1c1c22" }}>
      <video player={player}
             style={{ width: 320, height: 240, background: "#000000", fit: "contain" }} />
      <box style={{ width: 320, height: 6, radius: 3, background: "#3a3a44" }}>
        <box style={{ width: filled, height: 6, radius: 3, background: "#5b8def" }} />
      </box>
      <row style={{ gap: 10, align: "center" }}>
        <button key="toggle" onClick={toggle}
                style={{ width: 80, paddingY: 8, radius: 6, align: "center",
                         background: "#5b8def", color: "#ffffff", bold: true }}>
          {label}
        </button>
        <button key="back" onClick={() => player.seek(player.currentTime() - 1)}
                style={{ paddingX: 12, paddingY: 8, radius: 6, background: "#2c2c36", color: "#e0e0e6" }}>
          -1s
        </button>
        <button key="forward" onClick={() => player.seek(player.currentTime() + 1)}
                style={{ paddingX: 12, paddingY: 8, radius: 6, background: "#2c2c36", color: "#e0e0e6" }}>
          +1s
        </button>
        <text style={{ color: "#c8c8d0" }}>{clock(at) + " / " + clock(duration)}</text>
      </row>
      <row style={{ gap: 8, align: "center" }}>
        {speeds.map((x: number) => (
          <button key={"speed-" + String(x)} onClick={() => speed(x)}
                  style={{ paddingX: 12, paddingY: 6, radius: 6, color: "#ffffff",
                           background: player.rate() === x ? "#5b8def" : "#2c2c36" }}>
            {String(x) + "x"}
          </button>
        ))}
      </row>
      <text style={{ fontSize: 12, color: "#8a8a96" }}>{status()}</text>
    </box>
  );
}

const cfg = new Config();
cfg.title = "Player — Mullion";
cfg.width = 352;
cfg.height = 400;
run(cfg, render);
