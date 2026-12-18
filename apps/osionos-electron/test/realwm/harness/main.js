"use strict";

// Real-WM harness for the program panes (PP2, PP3, PP7, PP9, PP10, PP12, PP13, PP14). It reads one
// command per line on stdin and writes one JSON event per line on stdout.
// HARNESS_WIRING=panes drives native/programPanes.mjs directly, so a window manager ASAP has not
// measured can be measured. HARNESS_WIRING=views drives main's own wiring (desktop-program-views.js:
// opt-in, window-manager gate, crash, reload, close and quit hooks), as ASAP runs it.
const electron = require("electron");
const { app, BrowserWindow, Menu, ipcMain, screen } = electron;
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const readline = require("node:readline");

const WM_CLASS = 67;
const WM_TRANSIENT_FOR = 68;
const XA_WINDOW = 33;
const XA_STRING = 31;
const APP_DIR = path.resolve(__dirname, "../../..");
const NATIVE_DIR = path.join(APP_DIR, "native");
const TAB = "t1";
// PP7d: boxes go through the same cover main.js puts on Electron's dialog.
const boxes = require(path.join(APP_DIR, "desktop-box-cover.js")).createBoxCover(electron.dialog);
const { dialog } = boxes;

const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

function childEnv() {
  const drop = (k) => k.startsWith("ELECTRON_") || k.startsWith("HARNESS_");
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop(k)));
}

function parseCommand(raw) {
  const text = (raw || "").trim();
  if (!text) return [];
  if (text.startsWith("[")) return JSON.parse(text);
  return text.split(/\s+/);
}

// gio's part of a launch, as native/systemApps.mjs gets it (QC1): a per-launch token in the
// environment, and GIO_LAUNCHED_DESKTOP_FILE_PID naming the shell's pid, which exec keeps for the
// program. The launch then answers the one process it started, or a hand-off.
const systemApps = {
  async launch() {
    const argv = parseCommand(process.env.HARNESS_CMD);
    if (!argv.length) return { ok: false, reason: "no_cmd" };
    const { LAUNCH_TOKEN, SELF_PID, launchTick, recordLaunch } = await import(pathToFileURL(path.join(NATIVE_DIR, "launchRecord.mjs")).href);
    const token = randomUUID();
    const after = await launchTick();
    const env = { ...childEnv(), [LAUNCH_TOKEN]: token };
    const child = spawn("/bin/sh", ["-c", `export ${SELF_PID}=$$; exec "$@"`, "sh", ...argv], { env, stdio: "ignore", detached: true });
    child.unref();
    return { ok: true, ...(await recordLaunch({ id: "app1", name: "app1", token, after, waitMs: 5000 })) };
  },
  windowMatch: async () => ({ cls: process.env.HARNESS_CLASS || null, declared: Boolean(process.env.HARNESS_CLASS), terminal: process.env.HARNESS_TERMINAL === "1" }),
};

async function isBoxOf(x11, w, host) {
  const [cls, tr] = await Promise.all([
    x11.getProperty(w, WM_CLASS, XA_STRING).catch(() => ({ values: [] })),
    x11.getProperty(w, WM_TRANSIENT_FOR, XA_WINDOW).catch(() => ({ values: [] })),
  ]);
  return Buffer.from(cls.values).toString("latin1").startsWith("asap-program\0") && tr.values[0] === host;
}

// A reparenting window manager puts the container in its own frame, so the container is searched
// for three levels down (root, frame, wrapper) rather than among the root's children only.
async function findContainerIds(x11, host) {
  let level = [x11.root];
  for (let depth = 0; depth < 3; depth += 1) {
    const next = [];
    for (const parent of level) {
      const { children } = await x11.queryTree(parent).catch(() => ({ children: [] }));
      for (const w of children) {
        if (await isBoxOf(x11, w, host)) return { box: w, window: (await x11.queryTree(w)).children[0] ?? 0 };
        next.push(w);
      }
    }
    level = next;
  }
  return { box: 0, window: 0 };
}

async function panesWiring(x11, win, host) {
  const { createProgramPanes } = await import(pathToFileURL(path.join(NATIVE_DIR, "programPanes.mjs")).href);
  const panes = createProgramPanes({
    x11, host, ownPid: process.pid, ...systemApps,
    onState: (tab, state) => emit({ ev: "state", tab, state }),
  });
  boxes.coverWith(async () => { await panes.cover(); return () => panes.uncover(); });
  return {
    available: async () => ({ available: true }),
    open: () => panes.open(TAB, "app1"),
    place: (rect) => panes.place(TAB, rect),
    close: () => panes.close(TAB),
    releaseAll: () => panes.releaseAll(),
  };
}

function viewsWiring(win) {
  // The page has no preload, so main's "programs:state" messages are copied to the log here.
  const send = win.webContents.send.bind(win.webContents);
  win.webContents.send = (channel, payload) => {
    if (channel === "programs:state") emit({ ev: "state", tab: payload.tabId, state: payload.state });
    return send(channel, payload);
  };
  const { startProgramViews } = require(path.join(APP_DIR, "desktop-program-views.js"));
  const views = startProgramViews({
    ipcMain, app, allowed: () => true, window: () => (win.isDestroyed() ? null : win), dialog, coverWith: boxes.coverWith, systemApps,
    nativeDir: NATIVE_DIR, screen, configFile: path.join(app.getPath("userData"), "none.json"),
    optInFile: path.join(app.getPath("userData"), "program-panes.json"),
  });
  return {
    available: () => views.available(),
    open: () => views.open(TAB, "app1"),
    place: (rect) => views.place(TAB, rect),
    close: () => views.close(TAB),
    releaseAll: () => views.releaseAll(),
  };
}

const pageRect = (win, name) => win.webContents.executeJavaScript(`window.__${name}()`);

const COMMANDS = {
  async available({ wiring }) { emit({ ev: "available", ...(await wiring.available()) }); },
  async open({ wiring, x11, host, EVENT_MASK, tracked }) {
    const res = await wiring.open();
    if (!res.ok) return emit({ ev: "open_failed", reason: res.reason });
    const ids = await findContainerIds(x11, host);
    tracked.box = ids.box;
    // PP13: the harness's own watch on the container times its moves; PP7 keeps the focus mask.
    if (ids.box) await x11.changeWindowAttributes(ids.box, { eventMask: EVENT_MASK.focus | EVENT_MASK.structure });
    return emit({ ev: "ids", host, box: ids.box, window: ids.window });
  },
  async place({ wiring, win }) {
    const rect = await pageRect(win, "paneRect");
    await wiring.place(rect);
    emit({ ev: "placed", rect });
  },
  async hide({ wiring }) { await wiring.place(null); emit({ ev: "hidden" }); },
  async close({ wiring }) { emit({ ev: "closed", ...(await wiring.close()) }); },
  async releaseAll({ wiring }) { await wiring.releaseAll(); emit({ ev: "released" }); },
  // PP9: a dialog that does not block stdin, so stacking can be read while it shows.
  dialog({ win }) {
    void dialog.showMessageBox(win, { type: "info", title: "ASAP Dialog", message: "Dialog over pane", buttons: ["OK"] }).catch(() => {});
    emit({ ev: "dialog" });
  },
  crash({ win }) { win.webContents.forcefullyCrashRenderer(); emit({ ev: "crashed" }); },
  async reload({ win }) { await win.webContents.reload(); emit({ ev: "reloading" }); },
  closeWindow({ win }) { win.close(); emit({ ev: "window_closed" }); },
  // PP3: a reconnect must not add a second set of window listeners.
  listeners({ win }) {
    const wc = win.webContents;
    emit({ ev: "listeners", gone: wc.listenerCount("render-process-gone"), nav: wc.listenerCount("did-start-navigation"), closed: win.listenerCount("closed") });
  },
  minimize({ win }) { win.minimize(); emit({ ev: "minimized" }); },
  restore({ win }) { win.restore(); emit({ ev: "restored" }); },
  async quit({ wiring, x11 }) {
    if (process.env.HARNESS_WIRING !== "views") await wiring.releaseAll();
    x11.close();
    app.quit();
  },
};

function watchConfigures(x11, host, tracked) {
  // PP13: timestamps of the host's and the container's moves give the trail the container keeps.
  x11.onEvent((e) => {
    if (e.type !== "configure") return;
    if (e.window === host && e.event === host) emit({ ev: "configure", who: "host", t: performance.now(), x: e.x, y: e.y });
    if (tracked.box && e.window === tracked.box && e.event === tracked.box) emit({ ev: "configure", who: "box", t: performance.now(), x: e.x, y: e.y });
  });
}

app.whenReady().then(async () => {
  const { connectX11, EVENT_MASK } = await import(pathToFileURL(path.join(NATIVE_DIR, "x11Wire.mjs")).href);
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    x: 100, y: 60, width: 1200, height: 800, backgroundColor: "#222630",
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  ipcMain.on("field", (_e, value) => emit({ ev: "field", value }));
  await win.loadFile(path.join(__dirname, "page.html"));
  const host = win.getNativeWindowHandle().readUInt32LE(0);
  // The harness's own connection: it finds the container and times moves, never moves anything.
  const x11 = await connectX11();
  const tracked = { box: 0 };
  watchConfigures(x11, host, tracked);
  const wiring = process.env.HARNESS_WIRING === "views" ? viewsWiring(win) : await panesWiring(x11, win, host);
  const [paneRect, fieldRect] = await Promise.all([pageRect(win, "paneRect"), pageRect(win, "fieldRect")]);
  emit({ ev: "ready", host, pid: process.pid, paneRect, fieldRect });
  const ctx = { wiring, win, x11, host, EVENT_MASK, tracked };
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();
  rl.on("line", (line) => {
    const run = COMMANDS[line.trim()];
    if (run) chain = chain.then(() => run(ctx)).catch((err) => emit({ ev: "err", message: err.message }));
  });
});

app.on("window-all-closed", () => app.quit());
