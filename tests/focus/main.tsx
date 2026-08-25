// Public OS-window focus state and callbacks, exercised through the native
// event path by MULLION_DRIVE's focus/blur actions.

import {
  Config,
  isFocused,
  onWindowFocusChanged,
  run,
  windowFocused,
} from "../../runtime/app.js";

class State {
  focused: boolean = false;
}

const state = new State();

onWindowFocusChanged((window, focused: boolean) => {
  state.focused = focused;
  console.log(
    "focus:" + String(focused) +
    ":window:" + String(windowFocused(window)) +
    ":app:" + String(isFocused()),
  );
});

function App(): JSX.Element {
  return (
    <box style={{ grow: 1, padding: 20, background: "#ffffff" }}>
      <text style={{ fontSize: 16, color: "#20242e" }}>
        {state.focused ? "Focused" : "Not focused"}
      </text>
    </box>
  );
}

const cfg = new Config();
cfg.title = "Focus — Mullion";
cfg.width = 320;
cfg.height = 120;
run(cfg, (): number => App());
