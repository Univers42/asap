"use strict";
// Where a program from this computer opens (ruling apps-one-runtime OR11, OR12, OR15, OR17): the
// owner types the address in main's own box, main keeps it in its own owner-only file under
// userData (never in a synced workspace row), and no channel takes an address from the app's page.
// Nothing is loaded or read before the owner first asks (the owner's 2026-12-17 condition).
// Caveat: a program opened inside is its web app only: no tray icon, no global shortcut, no start
// with the computer, and a hidden one is frozen (OR4), so it runs no timers, plays no audio and
// shows no notifications until it is shown again (OR14). The box says so in words (OR12).
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { partitionDir, programPartition } = require("./desktop-app-views");

const STATE = "opensAsBox:state";
const ANSWER = "opensAsBox:answer";
const CANCELLED = Object.freeze({ ok: false, reason: "cancelled" });
const UNKNOWN_APP = Object.freeze({ ok: false, reason: "unknown_app" });

// Only the box's own top frame (its file: page) may call in.
function fromBox(event, win) {
  return Boolean(win) && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame
    && String(event.senderFrame.url).startsWith("file:");
}

/** file: main's opens-as JSON. views(): the app views once started, which close a retired
 *  partition's open view as they clear it; null before, when the folder is removed directly. */
function createOpensAs({ BrowserWindow, ipcMain, file, userData, scope, nativeDir, views = () => null,
  load = (name) => import(pathToFileURL(path.join(nativeDir, name)).href) }) {
  let opened = null;
  let box = null;
  const store = () => (opened ??= load("opensAs.mjs").then((lib) => ({ lib, choices: lib.openOpensAs({ file }) })));
  const used = () => opened !== null || fs.existsSync(file);
  const dirOf = (partition) => partitionDir(userData, programPartition(scope, partition));

  // A partition that fails to clear here is dropped by the app views' start sweep, which keeps
  // only the partitions this store still names.
  async function clear(lib, programId, partition) {
    if (!partition) return;
    try {
      const running = views();
      if (running) await running.forgetProgram(lib.programAppId(programId), partition);
      else await fs.promises.rm(dirOf(partition), { recursive: true, force: true });
    } catch (e) {
      console.error(`[desktop] opens-as: what ${programId} stored at its old address stays until the next start: ${e?.message ?? e}`);
    }
  }

  /** name: the program's name from main's own listing. Resolves once the owner answers or closes the box. */
  async function choose(programId, name) {
    const { lib, choices } = await store();
    if (!lib.programAppId(programId)) return UNKNOWN_APP;
    if (box) { box.focus(); return CANCELLED; }
    const win = new BrowserWindow({
      width: 480, height: 460, resizable: false, minimizable: false, maximizable: false, autoHideMenuBar: true, title: `Open ${name}`,
      webPreferences: { partition: "opens-as-box", preload: path.join(__dirname, "opens-as-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    box = win;
    return new Promise((resolve) => {
      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        ipcMain.removeHandler(STATE);
        ipcMain.removeHandler(ANSWER);
        box = null;
        if (!win.isDestroyed()) win.close();
        resolve(result);
      };
      const guarded = (fn) => async (event, ...args) => {
        if (done || !fromBox(event, win)) throw new Error("not the opens-as box");
        return fn(...args);
      };
      ipcMain.handle(STATE, guarded(() => ({ name: String(name), current: choices.choiceOf(programId) })));
      // A refused address is thrown back to the box, which shows why and stays open for another try.
      ipcMain.handle(ANSWER, guarded(async (answer) => {
        if (answer === "cancel") return finish(CANCELLED);
        const result = choices.choose(programId, answer === "program" ? null : String(answer?.address ?? ""));
        if (!result.ok) throw new Error(result.why ?? result.reason);
        await clear(lib, programId, result.retired);
        return finish({ ok: true, opensAs: result.opensAs });
      }));
      win.on("closed", () => finish(CANCELLED));
      win.loadFile(path.join(__dirname, "opens-as.html"));
    });
  }

  const decorate = async (view) => (used() ? (await store()).choices.decorate(view) : view);
  const find = async (appId) => (used() ? (await store()).choices.find(appId) : null);
  const partitions = async () => (used() ? (await store()).choices.partitions() : []);

  /** OR15: the bytes the program stored at its chosen address on this device. */
  async function storageOf(programId) {
    if (!used()) return { ok: true, bytes: 0 };
    const { lib, choices } = await store();
    const chosen = choices.find(lib.programAppId(programId));
    return { ok: true, bytes: chosen?.programId === programId ? await lib.storageBytes(dirOf(chosen.partition)) : 0 };
  }

  /** AO39: the program left the shelf; its address and what it stored there go too. */
  async function forget(programId) {
    if (!used()) return;
    const { lib, choices } = await store();
    const result = choices.choose(programId, null);
    if (result.ok) await clear(lib, programId, result.retired);
  }

  return { choose, decorate, find, partitions, storageOf, forget };
}

module.exports = { createOpensAs };
