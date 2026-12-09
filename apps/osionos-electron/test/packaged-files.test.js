// A module main.js or pty-host.js requires but the builder's "files" leaves out is missing from the
// installed app, which then fails at launch. Both builder configs must ship every local module.
// The files edition loads native/*.mjs by load("x.mjs") (desktop-files-edition.js), and those
// import each other by `from "./x.mjs"`: both are followed too.
// Caveat: reads require("./x"), load("x.mjs") and from "./x.mjs" by regex; a path built from a
// variable, or the codec's ".generated" join, is not seen (the codec is listed by hand).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
function localModules(entry, seen = new Set()) {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const source = fs.readFileSync(path.join(root, entry), "utf8");
  for (const [, name] of source.matchAll(/require\("\.\/([\w.-]+)"\)/g)) localModules(name.endsWith(".js") ? name : name + ".js", seen);
  return seen;
}
function nativeModules(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const source = fs.readFileSync(path.join(root, file), "utf8");
  const names = [...source.matchAll(/load\("([\w.-]+\.mjs)"\)|from "\.\/([\w.-]+\.mjs)"/g)].map((m) => m[1] || m[2]);
  for (const name of names) nativeModules(path.posix.join("native", name), seen);
  return seen;
}
const nativeShipped = [...nativeModules("desktop-files-edition.js")].filter((f) => f.startsWith("native/"));
const shipped = [...localModules("main.js"), ...localModules("pty-host.js"), "preload.js", ...nativeShipped];

describe("packaged files", () => {
  const configs = {
    "package.json build.files": JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).build.files,
    "electron-builder.native.json files": JSON.parse(fs.readFileSync(path.join(root, "electron-builder.native.json"), "utf8")).files,
  };
  for (const [name, files] of Object.entries(configs)) {
    it(`${name} ships every local module`, () => {
      assert.deepEqual(shipped.filter((f) => !files.includes(f)), []);
    });
  }
});
