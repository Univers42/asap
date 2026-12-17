"use strict";
// Where a program can be held inside ASAP at all (PP12, PP16): a native X11 session on Linux, a
// window manager and focus policy that were measured, and the owner's own opt-in. Nothing here
// touches X; the caller asks the window manager's name over its own connection.

const fs = require("node:fs");
const path = require("node:path");
const { configOf, flagOf } = require("./desktop-git");
const { readOwnerFile, replaceOwnerFile, discardTemp } = require("./desktop-owner-file");

const MEASURED_WMS = new Set(["KWin"]);
// Caveat: a larger file at the path reads as no choice, so programs stay off until the box is answered again.
const MAX_OPT_IN_BYTES = 64;

// PP16: Flipping the gate needs every admission condition green on one commit, so a release
// carries programPanesAdmitted only once that commit exists. Until then the owner's switch is
// refused and an opt-in file left by an admitted build counts for nothing; the developer's
// variable admits the box for measuring.
const isAdmitted = (env, configFile) => Boolean(env.ASAP_PROGRAM_PANES) || configOf(configFile).programPanesAdmitted === true;

// PP16: Even a measured desktop needs the owner's opt-in. The environment is the developer's
// override, then the owner's own choice, then the shipped config.
function chosenOptIn(optInFile) {
  const { on } = (optInFile && readOwnerFile(optInFile, fs, MAX_OPT_IN_BYTES)) || {};
  return typeof on === "boolean" ? on : undefined;
}
function wantsProgramPanes(env, configFile, optInFile) {
  const chosen = isAdmitted(env, configFile) ? chosenOptIn(optInFile) : undefined;
  return flagOf(env.ASAP_PROGRAM_PANES, chosen ?? configOf(configFile).programPanes, false);
}

// S10 MD1: macOS docking has its own admission (the S10 gate-on conditions, measured on the Mac)
// and the same default-off owner switch. Unadmitted, darwin answers "not_linux" as before.
const isMacAdmitted = (env, configFile) => Boolean(env.ASAP_MAC_DOCK) || configOf(configFile).macDockAdmitted === true;
function wantsMacDock(env, configFile, optInFile) {
  const chosen = isMacAdmitted(env, configFile) ? chosenOptIn(optInFile) : undefined;
  return flagOf(env.ASAP_MAC_DOCK, chosen ?? configOf(configFile).macDock, false);
}

function saveOptIn(optInFile, on) {
  const paths = { file: optInFile, temp: `${optInFile}.${process.pid}.tmp` };
  try {
    fs.mkdirSync(path.dirname(optInFile), { recursive: true });
    replaceOwnerFile(paths, { on }, fs);
    return true;
  } catch (e) {
    discardTemp(paths.temp, fs);
    console.error("[programs] opt-in:", e.message);
    return false;
  }
}

// PP12: Forcing Electron onto X11 cannot turn a Wayland session into a native X11 session. A session
// that can never hold a program is named before "off", so the page never offers a switch for it.
function sessionReason({ platform, ozone, env }) {
  if (platform !== "linux") return "not_linux";
  if (env.WAYLAND_DISPLAY !== undefined || ozone === "wayland") return "wayland";
  return env.XDG_SESSION_TYPE === "x11" ? null : "not_x11_session";
}

const unavailableReason = (options) => sessionReason(options) ?? (options.parseDisplay(options.env.DISPLAY) ? null : "no_display");

// PP12: KWin defaults to ClickToFocus when the owner has no override in [Windows].
function usesClickToFocus(env) {
  const dir = env.XDG_CONFIG_HOME || (env.HOME && path.join(env.HOME, ".config"));
  if (!dir) return true;
  let contents;
  try {
    contents = fs.readFileSync(path.join(dir, "kwinrc"), "utf8");
  } catch (e) {
    return e.code === "ENOENT";
  }
  let windows = false;
  let policy = "ClickToFocus";
  for (const line of contents.split(/\r?\n/)) {
    if (line.trimStart().startsWith("[")) windows = line.trim() === "[Windows]";
    const setting = windows && line.match(/^\s*FocusPolicy\s*=(.*)$/);
    if (setting) policy = setting[1].trim();
  }
  return policy === "ClickToFocus";
}

async function managerRefusal(panesModule, x11, env) {
  const name = await panesModule.readWindowManager(x11);
  if (name === null) return "no_wm";
  if (!MEASURED_WMS.has(name)) return "wm_not_measured";
  return usesClickToFocus(env) ? null : "focus_policy_not_measured";
}

module.exports = { isAdmitted, wantsProgramPanes, isMacAdmitted, wantsMacDock, saveOptIn, sessionReason, unavailableReason, managerRefusal };
