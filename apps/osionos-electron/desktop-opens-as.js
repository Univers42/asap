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
const LOCAL_OFFER = "This address is on this computer or its network. A program opens inside at a public https address only, but you can add this one to Private apps.";
const NOT_LOCAL = "only an address on this computer or its network goes to Private apps";

// Only the box's own top frame (its file: page) may call in.
function fromBox(event, win) {
  return Boolean(win) && event.sender === win.webContents && event.senderFrame === event.sender.mainFrame
    && String(event.senderFrame.url).startsWith("file:");
}

/** file: main's opens-as JSON. views(): the app views once started, which close the program's open
 *  view as they empty or drop its partition; null before, when no session holds one and the folder
 *  is removed directly. mainWindow(): the app's window the box sits on, null when there is none. */
function createOpensAs({ BrowserWindow, ipcMain, file, userData, scope, nativeDir, views = () => null, mainWindow = () => null,
  load = (name) => import(pathToFileURL(path.join(nativeDir, name)).href) }) {
  let opened = null;
  let box = null;
  const measuring = new Map();
  const store = () => (opened ??= load("opensAs.mjs").then((lib) => ({ lib, choices: lib.openOpensAs({ file }) })));
  const used = () => opened !== null || fs.existsSync(file);
  const dirOf = (partition) => partitionDir(userData, programPartition(scope, partition));

  // A partition that fails to go here is dropped by the app views' start sweep, which keeps only
  // the partitions this store still names.
  async function drop(lib, programId, partition) {
    if (!partition) return;
    try {
      const running = views();
      if (running) await running.forgetProgram(lib.programAppId(programId), partition);
      else await fs.promises.rm(dirOf(partition), { recursive: true, force: true });
    } catch (e) {
      console.error(`[desktop] opens-as: what ${programId} stored at its old address stays until the next start: ${e?.message ?? e}`);
    }
  }

  // OR11: the new address takes the partition over only once the old one's data is gone. A cookie
  // the old address set for its parent domain (Domain=slack.com at app.slack.com) would otherwise
  // sign the new one in, so a failed clear leaves the program opening as itself, never half-cleared.
  async function settle(lib, choices, programId, { toClear, retired }) {
    if (toClear) {
      try {
        const running = views();
        if (running) await running.clearProgram(lib.programAppId(programId), toClear);
        else await fs.promises.rm(dirOf(toClear), { recursive: true, force: true });
      } catch (e) {
        choices.choose(programId, null);
        await drop(lib, programId, toClear);
        throw new Error(`what it stored at its old address could not be emptied (${e?.message ?? e}); it opens as the program for now, try the address again`);
      }
    }
    await drop(lib, programId, retired);
  }

  /** name: the program's name from main's own listing. Resolves once the owner answers or closes the box. */
  async function choose(programId, name) {
    const { lib, choices } = await store();
    if (!lib.programAppId(programId)) return UNKNOWN_APP;
    // A page that asks again while the box is open moves no window: only the owner's own action does.
    if (box) return CANCELLED;
    const parent = mainWindow();
    const onParent = parent && !parent.isDestroyed() ? { parent, modal: true } : {};
    // A session is never torn down (OR38(b)), so main's boxes share the attached-databases box's
    // in-memory one rather than each leaving its own behind.
    const win = new BrowserWindow({
      width: 480, height: 560, resizable: false, minimizable: false, maximizable: false, autoHideMenuBar: true, title: `Open ${name}`, ...onParent,
      webPreferences: { partition: "mounts-window", preload: path.join(__dirname, "opens-as-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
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
      // A refusal is answered to the box, which shows why and stays open for another try; only a
      // stranger's call throws, so the owner's typo never reaches main's error log (D2).
      ipcMain.handle(ANSWER, guarded(async (answer) => {
        if (answer === "cancel") return finish(CANCELLED);
        const typed = answer === "program" ? null : String(answer?.address ?? "");
        // D1: a local address never becomes the program's (OR5); the page gets main's own reading
        // of it to add to Private apps, so no address travels from the page to main.
        const local = typed === null ? null : lib.readLocalAddress(typed);
        if (local && answer?.private === true) return finish({ ok: true, private: { name: String(name), address: local } });
        if (local) return { ok: false, reason: "local", why: LOCAL_OFFER, address: local };
        if (answer?.private === true) return { ok: false, reason: "refused", why: NOT_LOCAL };
        const result = choices.choose(programId, typed);
        if (!result.ok) return { ok: false, reason: result.reason, why: result.why ?? result.reason };
        try {
          await settle(lib, choices, programId, result);
        } catch (e) {
          return { ok: false, reason: "not_cleared", why: e.message };
        }
        return finish({ ok: true, opensAs: result.opensAs });
      }));
      win.on("closed", () => finish(CANCELLED));
      // A modal box on macOS is a sheet with no close button: a dead page must not leave the app's
      // window waiting on it.
      win.webContents.on("render-process-gone", () => finish(CANCELLED));
      win.loadFile(path.join(__dirname, "opens-as.html"));
    });
  }

  const decorate = async (view) => (used() ? (await store()).choices.decorate(view) : view);
  const find = async (appId) => (used() ? (await store()).choices.find(appId) : null);
  const partitions = async () => (used() ? (await store()).choices.partitions() : []);

  async function measure(programId) {
    const { lib, choices } = await store();
    const chosen = choices.find(lib.programAppId(programId));
    return { ok: true, bytes: chosen?.programId === programId ? await lib.storageBytes(dirOf(chosen.partition)) : 0 };
  }

  /** OR15: the bytes the program stored at its chosen address on this device. Asks that arrive
   *  while the folder is being walked share that one walk.
   *  Caveat: an ask that joins a walk already under way can miss bytes written after it began, so
   *  it under-reports by what the app wrote in those milliseconds; the next ask walks again. */
  async function storageOf(programId) {
    if (!used()) return { ok: true, bytes: 0 };
    if (!measuring.has(programId)) measuring.set(programId, measure(programId).finally(() => measuring.delete(programId)));
    return measuring.get(programId);
  }

  /** AO39: the program left the shelf; its address and what it stored there go too. */
  async function forget(programId) {
    if (!used()) return;
    const { lib, choices } = await store();
    const result = choices.choose(programId, null);
    if (result.ok) await drop(lib, programId, result.retired);
  }

  return { choose, decorate, find, partitions, storageOf, forget };
}

module.exports = { createOpensAs };
