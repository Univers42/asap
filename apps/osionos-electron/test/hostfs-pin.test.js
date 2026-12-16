"use strict";
// asap #252: the pretest build says when apps/osionos/app is not at the commit groot pins, so a host-fs
// failure caused by a stale checkout is not read as a bug in the change under test.
const { it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

it("names the checkout's commit and the pin when they differ, and nothing when they agree", async (t) => {
  const { offPin } = await import("../native/build-hostfs.mjs");
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hostfs-pin-")));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const app = path.join(top, "app");
  fs.mkdirSync(app);
  git(app, "init", "-q");
  git(app, "commit", "-q", "--allow-empty", "-m", "pinned");
  const pin = git(app, "rev-parse", "HEAD");
  git(top, "init", "-q");
  git(top, "add", "app");
  git(top, "commit", "-q", "-m", "pin app");
  assert.equal(offPin(app), null);
  git(app, "commit", "-q", "--allow-empty", "-m", "moved on");
  assert.deepEqual(offPin(app), { head: git(app, "rev-parse", "HEAD"), pin });
  assert.equal(offPin(top), null, "a checkout that no repository pins is not judged");
});
