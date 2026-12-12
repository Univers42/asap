// LF10 (ADR 0098): the files edition answers fs requests with the Connector's own modules, copied
// byte-identical at build time. A copy that drifts from the app's source is a fork, so each one is
// hashed against its source here, and the builder must ship every copy.
const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { execFileSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const source = path.join(root, "..", "osionos", "app", "packages", "osionos-node");
const builder = path.join(root, "native", "build-hostfs.mjs");
const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const build = (out) => execFileSync(process.execPath, [builder, ...(out ? [out] : [])], { encoding: "utf8" });

describe("the Connector's fs modules in the files edition (LF10)", () => {
  let modules;
  before(async () => {
    build();
    ({ HOSTFS_MODULES: modules } = await import(pathToFileURL(builder).href));
  });

  it("copies every module byte-identical to the app's source", () => {
    assert.ok(modules.length >= 7);
    for (const name of modules) {
      assert.equal(sha(path.join(root, "native", ".generated", "hostfs", name)), sha(path.join(source, name)), name);
    }
  });

  it("copies the modules each copy imports, so none reaches outside the folder", () => {
    for (const name of modules) {
      const text = fs.readFileSync(path.join(source, name), "utf8");
      for (const [, dep] of text.matchAll(/from '\.\/([\w.-]+\.mjs)'/g)) assert.ok(modules.includes(dep), `${name} imports ${dep}`);
      assert.doesNotMatch(text, /from '\.\.\//, name);
    }
  });

  it("writes to the folder it is given and is safe to run twice", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "hostfs-"));
    try {
      build(out);
      build(out);
      assert.deepEqual(fs.readdirSync(out).sort(), [...modules].sort());
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  });

  it("is listed in the builder's files, so the installed app carries every copy", () => {
    const files = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).build.files;
    for (const name of modules) assert.ok(files.includes(`native/.generated/hostfs/${name}`), name);
  });
});
