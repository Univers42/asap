// A module main.js or pty-host.js requires but the builder's "files" leaves out is missing from the
// installed app, which then fails at launch. Every local module is followed from the entry files,
// whatever reaches it: require("./x"), load("x.mjs") (native/, desktop-files-edition.js and
// desktop-program-views.js load that way), and `from "./x.mjs"` / `from "../x.js"`. Following load()
// only from two named files missed native/programWindow.mjs, which programPanes.mjs imports
// (Windows release run on 205ad6484, 2026-12-17).
// Caveat: reads those four forms by regex; a path built from a variable, or the codec's ".generated"
// join, is not seen (the codec is listed by hand), and a matching string in a comment is followed too.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
function localModules(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const source = fs.readFileSync(path.join(root, file), "utf8");
  const dir = path.posix.dirname(file);
  for (const [, name] of source.matchAll(/require\("\.\/([\w.-]+)"\)/g)) localModules(path.posix.join(dir, name.endsWith(".js") ? name : name + ".js"), seen);
  for (const [, name] of source.matchAll(/load\("([\w.-]+\.mjs)"\)/g)) localModules(`native/${name}`, seen);
  for (const [, name] of source.matchAll(/from "(\.{1,2}\/[\w.-]+\.m?js)"/g)) localModules(path.posix.join(dir, name), seen);
  return seen;
}
const shipped = [...["main.js", "pty-host.js", "pieces-host.js"].reduce((seen, entry) => localModules(entry, seen), new Set()), "preload.js"];

describe("packaged files", () => {
  const configs = {
    "package.json build.files": JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).build.files,
  };
  for (const [name, files] of Object.entries(configs)) {
    it(`${name} ships every local module`, () => {
      assert.deepEqual(shipped.filter((f) => !files.includes(f)), []);
    });
    // Every run-time dependency is shipped by a node_modules pattern, so a require of one never
    // fails only in the installed app.
    it(`${name} ships every dependency`, () => {
      const deps = Object.keys(JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).dependencies);
      const shipsDep = (dep) => files.some((f) => f === `node_modules/${dep}/**/*` || (f.endsWith("/**/*") && `node_modules/${dep}/`.startsWith(f.slice(0, -4))));
      assert.deepEqual(deps.filter((dep) => !shipsDep(dep)), []);
    });
  }
  // S10: osascript runs the docking helper from a plain file; inside app.asar it cannot read it.
  it("ships the macOS docking helper outside the asar", () => {
    const { files, asarUnpack } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).build;
    assert.ok(files.includes("native/macDockHelper.js"));
    assert.ok(asarUnpack.includes("native/macDockHelper.js"));
  });
});
