// Server profiles (groot ADR 0091 L14–L16): one shell runs this build's own app ("local") or
// loads a remote ASAP server's own web app (beta, production, or one custom URL). A remote
// profile gets no preload, its own persist: partition (which never has the app: protocol), and
// navigation pinned to its origin; so it reaches no local power and no local data. Switching
// saves the choice and relaunches, so one process only ever serves one profile.
const { readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PRESETS = Object.freeze({
  local: { label: "This computer", url: null },
  beta: { label: "Beta", url: "https://baas-beta.tail10f2ea.ts.net" },
  production: { label: "Production", url: "https://baas.tail10f2ea.ts.net:8443" },
});

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

// The origin of a server URL the owner may choose, or null. https anywhere; http only on
// loopback (a server on this computer). No credentials, no other scheme.
function serverOrigin(text) {
  let url;
  try { url = new URL(String(text ?? "").trim()); } catch { return null; }
  if (url.username || url.password) return null;
  if (url.protocol === "https:") return url.origin;
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) return url.origin;
  return null;
}

// The active profile as { name, origin } (origin null for local). An unreadable, unknown or
// invalid store falls back to local: a broken file must not point the app at a stranger.
function activeProfile(file) {
  let stored;
  try { stored = JSON.parse(readFileSync(file, "utf8")); } catch { return { name: "local", origin: null }; }
  const name = String(stored?.active ?? "local");
  if (name === "custom") {
    const origin = serverOrigin(stored?.custom);
    return origin ? { name, origin } : { name: "local", origin: null };
  }
  if (!Object.hasOwn(PRESETS, name)) return { name: "local", origin: null };
  return { name, origin: PRESETS[name].url ? new URL(PRESETS[name].url).origin : null };
}

// Saves a choice; returns the profile it activates, or throws on an invalid custom URL.
function chooseProfile(file, name, customUrl) {
  let current = {};
  try { current = JSON.parse(readFileSync(file, "utf8")); } catch { /* first choice */ }
  if (name === "custom") {
    const origin = serverOrigin(customUrl);
    if (!origin) throw new Error("A server URL must be https, or http on this computer (127.0.0.1 or localhost).");
    current = { ...current, active: "custom", custom: origin };
  } else if (Object.hasOwn(PRESETS, name)) {
    current = { ...current, active: name };
  } else {
    throw new Error(`Unknown profile ${name}`);
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(current, null, 2), { mode: 0o600 });
  return activeProfile(file);
}

// One storage partition per remote origin, so caches, cookies and the offline outbox of one
// server never meet another's or the local app's (which keeps the default session).
function partitionFor(origin) {
  return `persist:server-${crypto.createHash("sha256").update(origin).digest("hex").slice(0, 16)}`;
}

// The saved custom server, valid or "" (the chooser pre-fills it even when another profile is on).
function customOrigin(file) {
  try { return serverOrigin(JSON.parse(readFileSync(file, "utf8"))?.custom) || ""; } catch { return ""; }
}

function isSameOrigin(url, origin) {
  try { return new URL(url).origin === origin; } catch { return false; }
}

module.exports = { PRESETS, serverOrigin, activeProfile, chooseProfile, customOrigin, partitionFor, isSameOrigin };
