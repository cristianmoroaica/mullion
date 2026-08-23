// The comparison app: same task list, same window size, same data file, built
// the way an Electron app normally is.
const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DATA = path.join(os.homedir(), ".local/share/mullion/tasks.txt");

function load() {
  if (!fs.existsSync(DATA)) return [];
  return fs.readFileSync(DATA, "utf8").split("\n").filter(Boolean).map((line) => {
    const [id, done, ...rest] = line.split("|");
    return { id: Number(id), done: done === "1", title: rest.join("|") };
  });
}

function save(tasks) {
  fs.mkdirSync(path.dirname(DATA), { recursive: true });
  fs.writeFileSync(DATA, tasks.map((t) => `${t.id}|${t.done ? 1 : 0}|${t.title}`).join("\n") + "\n");
}

ipcMain.handle("load", () => load());
ipcMain.handle("save", (_e, tasks) => save(tasks));

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 760, height: 560, title: "Tasks — Electron",
    webPreferences: { preload: path.join(__dirname, "preload.js") }
  });
  win.loadFile("index.html");
  // Benchmark hook: quit as soon as the first frame is on screen, so startup can
  // be timed the same way mullion's is (exec to first painted frame).
  if (process.env.BENCH_EXIT_ON_PAINT) {
    win.once("ready-to-show", () => app.quit());
  }
});
app.on("window-all-closed", () => app.quit());
