"use strict";
// Connected apps' pieces (native/integrations.mjs) run in pieces-host.js as a utilityProcess:
// no fuse is turned on and no port is opened; main forks it on the first call and stops it when idle.
const path = require("node:path");

const { mkdirSync } = require("node:fs");

// Review finding 6 and ruling IN4: the host sees no variable of the app's but these, so nothing in
// the owner's environment (ANTHROPIC_BASE_URL, OPENAI_BASE_URL, a proxy) can redirect a key; and its
// output goes nowhere, so a piece that logs a response body logs no key. HOME and TMPDIR point into
// the app's own data (ruling p1-pieces C5): the Gemini bundle carries Google's auth library, which
// reads HOME's gcloud settings, and no piece needs the owner's dotfiles.
const INHERITED = ["PATH", "LANG", "LC_ALL", "TZ", "SYSTEMROOT", "WINDIR"];
function hostEnv(dataDir, parent = process.env) {
  const home = path.join(dataDir, "pieces", "home");
  const tmp = path.join(dataDir, "pieces", "tmp");
  for (const dir of [home, tmp]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const own = { HOME: home, USERPROFILE: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
  return { ...Object.fromEntries(INHERITED.filter((k) => parent[k] !== undefined).map((k) => [k, parent[k]])), ...own };
}

// dataDir: the app's userData folder; the host's HOME and TMPDIR are made inside it, owner-only.
function piecesHostStarter(utilityProcess, dataDir) {
  return ({ onMessage, onExit }) => {
    const child = utilityProcess.fork(path.join(__dirname, "pieces-host.js"), [], { serviceName: "asap-pieces", env: hostEnv(dataDir), stdio: "ignore" });
    child.on("message", onMessage);
    child.on("exit", onExit);
    return { post: (message) => child.postMessage(message), kill: () => child.kill() };
  };
}

module.exports = { piecesHostStarter, hostEnv };
