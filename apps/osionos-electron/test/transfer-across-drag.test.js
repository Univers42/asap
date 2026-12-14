"use strict";
// A drag between a machine frame and a "This computer" frame (groot ruling machines-writes Amendment
// 3, MW69/MW70/MW71): each end goes through its own frame's session and both land on the paste path.
const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { machinePasteWorld, ID_A, ID_B } = require("./support/machine-paste-world.js");

const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

async function dragged(at, root, rel) {
  const nonce = crypto.randomBytes(16).toString("hex");
  assert.deepEqual(await at.call({ op: "dragBegin", nonce, root, rel }), { ok: true });
  return nonce;
}
const drop = (at, token, root, mode, toDir = "") => at.call({ op: "dropTransfer", token, root, toDir, mode });

describe("drag across this computer and a machine", () => {
  it("cuts a machine file onto this computer and deletes it on the machine", async (t) => {
    const at = await machinePasteWorld(t, made);
    fs.writeFileSync(at.onMachine("far.md"), "far");
    const token = await dragged(at, at.machineRoot, "far.md");
    assert.deepEqual(await drop(at, token, ID_B, "cut"), { ok: true, pasted: true, rel: "far.md", kept: [] });
    assert.equal(at.rig.read(ID_B, "far.md"), "far");
    assert.equal(fs.existsSync(at.onMachine("far.md")), false);
    at.assertNoLeak();
  });

  it("copies a local file onto the machine and keeps the local one", async (t) => {
    const at = await machinePasteWorld(t, made);
    at.rig.write(ID_A, "near.md", "near");
    const token = await dragged(at, ID_A, "near.md");
    assert.equal((await drop(at, token, at.machineRoot, "copy")).pasted, true);
    assert.equal(fs.readFileSync(at.onMachine("near.md"), "utf8"), "near");
    assert.equal(at.rig.read(ID_A, "near.md"), "near");
  });

  it("moves inside one machine folder without a copy", async (t) => {
    const at = await machinePasteWorld(t, made);
    fs.mkdirSync(at.onMachine("into"));
    fs.chmodSync(at.onMachine("into"), 0o755);
    fs.writeFileSync(at.onMachine("m.md"), "m");
    const token = await dragged(at, at.machineRoot, "m.md");
    assert.equal((await drop(at, token, at.machineRoot, "cut", "into")).pasted, true);
    assert.equal(fs.readFileSync(at.onMachine("into/m.md"), "utf8"), "m");
    assert.equal(at.rig.boxes.length, 0, "a move inside one root asks no transfer box");
  });

});
