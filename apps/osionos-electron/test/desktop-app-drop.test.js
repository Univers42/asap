"use strict";

// The channel a dropped shortcut travels on (desktop-app-drop.js, ruling apps-os AO41): only the
// app's top frame is answered, and the answer is the address and the name the app's own reader
// (the codec's parseDroppedFile) finds in the file.

const { it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { registerAppDrop } = require("../desktop-app-drop");

const NATIVE = path.join(__dirname, "..", "native");
let dir;
let handler;
let allow = true;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "app-drop-"));
  const codec = await import(pathToFileURL(path.join(NATIVE, ".generated", "omdCodec.mjs")).href);
  assert.equal(typeof codec.parseDroppedFile, "function", "the codec is older than the app: rebuild it (node native/build-codec.mjs) from an app checkout at f0baa56b or later");
  const ipcMain = { handle: (channel, listener) => { assert.equal(channel, "apps:read-shortcut"); handler = listener; } };
  registerAppDrop({ ipcMain, allowed: () => allow, nativeDir: NATIVE, parse: codec.parseDroppedFile });
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const put = (name, content) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
};

it("answers a Windows shortcut with its address and its file name", async () => {
  const file = put("Team wiki.url", "[InternetShortcut]\r\nURL=https://wiki.example:8443/home\r\nIconFile=C:\\\\secret.ico\r\n");
  assert.deepEqual(await handler({}, file), { ok: true, url: "https://wiki.example:8443/home", name: "Team wiki" });
});

it("answers a Linux link entry with the name the entry gives, and never its command", async () => {
  const file = put("crm.desktop", "[Desktop Entry]\nType=Link\nName=CRM\nURL=http://localhost:3000/\nExec=rm -rf /\n");
  assert.deepEqual(await handler({}, file), { ok: true, url: "http://localhost:3000/", name: "CRM" });
  const program = put("tool.desktop", "[Desktop Entry]\nType=Application\nName=Tool\nExec=tool --url http://localhost:3000/\n");
  assert.equal((await handler({}, program)).ok, false);
});

it("refuses a frame that is not the app's own, without touching the file", async () => {
  allow = false;
  try {
    assert.deepEqual(await handler({}, path.join(dir, "missing.url")), { ok: false, reason: "unsupported" });
  } finally { allow = true; }
});

it("refuses what is not a path to a shortcut", async () => {
  for (const dropped of [undefined, null, 7, {}, "", "relative.url", put("notes.txt", "https://example.com/"), path.join(dir, "missing.url")]) {
    const answer = await handler({}, dropped);
    assert.equal(answer.ok, false, String(dropped));
    assert.equal(typeof answer.reason, "string");
  }
});
