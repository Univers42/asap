"use strict";
// S10 grep tests on main's docking code (the helper's own are in mac-dock-helper.test.js).
// Caveat: a source grep, comments stripped; it misses a call built from a computed name
// (`obj["AX" + "Raise"]`) and a forbidden word inside a string that only names it.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const MAIN_FILES = ["desktop-mac-dock.js", ...fs.readdirSync(path.join(root, "native")).filter((f) => /^mac[A-Z].*\.mjs$/u.test(f)).map((f) => `native/${f}`)];
const codeOf = (file) => fs.readFileSync(path.join(root, file), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\*)/u.test(l)).join("\n");

describe("main's docking surface (S10)", () => {
  it("covers the glue and every macDock module", () => {
    for (const file of ["desktop-mac-dock.js", "native/macDock.mjs", "native/macDockClient.mjs", "native/macLaunchRecord.mjs"]) assert.ok(MAIN_FILES.includes(file), file);
  });

  it("MD17 main sends no event, key, AX action, value set, focus or activation to a program", () => {
    const forbidden = /AXPress|AXRaise|AXFocused|AXMain|keystroke|key code|CGEvent|activateWithOptions|\.activate\(|setFrontmost|\.focus\(/u;
    for (const file of MAIN_FILES) assert.doesNotMatch(codeOf(file), forbidden, file);
  });

  it("MD26 no product decision reads the frontmost app", () => {
    for (const file of MAIN_FILES) assert.doesNotMatch(codeOf(file), /frontmost|lsappinfo/iu, file);
  });

  it("MD9 main allows only a pid from the launch record", () => {
    const code = codeOf("native/macDock.mjs");
    const allows = [...code.matchAll(/request\("allow", \[([^\]]+)\]\)/gu)].map((m) => m[1]);
    assert.ok(allows.length > 0);
    assert.deepEqual([...new Set(allows)].sort(), ["pid", "tab.pid"]);
    assert.match(code, /const \{ pid \} = started\.record;/u);
  });

  it("MD23 the docking glue is reached only from an admitted darwin build", () => {
    const views = codeOf("desktop-program-views.js");
    const requires = views.split("\n").filter((l) => l.includes("desktop-mac-dock"));
    assert.ok(requires.length > 0);
    for (const line of requires) assert.match(line, /\bmac \?/u, line);
    assert.match(views, /const mac = platform === "darwin" && isMacAdmitted\(env, configFile\);/u);
    for (const file of fs.readdirSync(root).filter((f) => /^desktop-.*\.js$/u.test(f) && !["desktop-program-views.js", "desktop-mac-dock.js"].includes(f))) {
      assert.doesNotMatch(codeOf(file), /desktop-mac-dock|native\/macDock|macDock\.mjs/u, file);
    }
  });
});
