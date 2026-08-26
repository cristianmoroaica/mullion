import {
  Config,
  Win,
  activateWindow,
  closeWindow,
  hideWindow,
  onWindowCloseRequest,
  run,
  windowVisible,
} from "../../runtime/app.js";
import { createTray } from "../../runtime/tray.js";

let state = "ready";

function render(): number {
  return (
    <box style={{ padding: 16, background: "#f5f6fa" }}>
      <text style={{ fontSize: 15, bold: true, color: "#222733" }}>Tray lifecycle</text>
      <text style={{ fontSize: 12, color: "#59627a" }}>{state}</text>
    </box>
  );
}

function ready(win: Win): void {
  const tray = createTray("", "Mullion tray test");
  if (tray === null) throw new Error("test tray unavailable");
  console.log("ready visible=" + String(windowVisible(win)));

  onWindowCloseRequest(win, (target: Win): boolean => {
    hideWindow(target);
    state = "hidden";
    console.log("close hidden=" + String(!windowVisible(target)));
    return false;
  });

  tray.addButton("open", "Open", (_entry): void => {
    const raised = activateWindow(win);
    state = "open";
    console.log("open visible=" + String(windowVisible(win)) + " raised=" + String(raised));
  });
  tray.addSeparator("separator");
  tray.addButton("close-window", "Destroy test window", (_entry): void => {
    closeWindow(win);
    console.log("window closed");
  });
  tray.addButton("finish", "Finish", (_entry): void => {
    tray.dispose();
    console.log("tray finished");
  });
}

const cfg = new Config();
cfg.title = "Tray lifecycle test";
cfg.width = 260;
cfg.height = 120;
run(cfg, render, ready);
