// Standalone packaged smoke for OS file permissions (S1 a-c, S2 a-b): the OS decides what
// a file tab may change, even under an editable "This computer" grant.
//   node disk-perms-smoke.mjs <debug port> <absolute path of the fixture folder>
// Runs on the same machine as the app (installed Linux app via ~/.claude/tools/osionos/desktop-look/linux-app.sh,
// or a Mac test copy) with the fixture folder already granted.
// Caveat: an IOv2 report every 100 ms and a 1.2 s autosave mean the waits are seconds; a slow host
// reads FAIL on "saved" rows — noisy, safe; the root row needs passwordless sudo, else SKIP; a
// person using the window makes it wrong either way.
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { clickRow, connect, evaluate, markOwner, ownerIframe, press, showThisComputer, sleep, type, until, verdicts } from "./disk-cdp.mjs";

const [port, fixtureDir] = process.argv.slice(2);
const standalone = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (standalone && (!port || !fixtureDir || !isAbsolute(fixtureDir))) {
  console.error("usage: node disk-perms-smoke.mjs <debug port> <absolute path of the fixture folder>");
  process.exit(2);
}

const app = connect(port);
const verdict = verdicts();
const skip = (name, why) => console.log(`SKIP ${name} — ${why}`);
const editorLines = 'document.querySelector(".monaco-editor .view-lines")';
const readonlyMsgs = ["Your system does not let you change this file.", "Read-only file"];

const digest = (file) => {
  try { return createHash("sha256").update(readFileSync(file)).digest("hex"); }
  catch { return null; }
};

const hasReadOnly = (text) => typeof text === "string" && readonlyMsgs.some((msg) => text.includes(msg));

async function waitFor(read, accept, ms) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() <= deadline) {
    last = await read().catch(() => undefined);
    if (accept(last)) return last;
    await sleep(250);
  }
  return last;
}

function canSudoRoot() {
  if (typeof process.getuid === "function" && process.getuid() === 0) return { ok: true, reason: "" };
  try {
    execFileSync("sudo", ["-n", "true"], { stdio: "ignore" });
    return { ok: true, reason: "" };
  } catch {
    return { ok: false, reason: "passwordless sudo unavailable" };
  }
}

function buildFixture() {
  const paths = {
    owner: join(fixtureDir, "owner.txt"),
    osLocked: join(fixtureDir, "os-locked.txt"),
    lockedDir: join(fixtureDir, "os-locked-dir"),
    inside: join(fixtureDir, "os-locked-dir", "inside.txt"),
    chmodLift: join(fixtureDir, "chmod-lift.txt"),
    immutable: join(fixtureDir, "immutable.txt"),
    aclDeny: join(fixtureDir, "acl-deny.txt"),
    rootOwned: join(fixtureDir, "root-owned.txt"),
  };
  mkdirSync(paths.lockedDir, { recursive: true });
  writeFileSync(paths.owner, "owner\n");
  writeFileSync(paths.osLocked, "locked\n");
  writeFileSync(paths.inside, "inside\n");
  writeFileSync(paths.chmodLift, "lift\n");
  chmodSync(paths.owner, 0o644);
  chmodSync(paths.osLocked, 0o444);
  chmodSync(paths.inside, 0o644);
  chmodSync(paths.lockedDir, 0o555);
  chmodSync(paths.chmodLift, 0o444);

  if (process.platform === "darwin") {
    writeFileSync(paths.immutable, "immutable\n");
    chmodSync(paths.immutable, 0o644);
    execFileSync("chflags", ["uchg", paths.immutable]);
    writeFileSync(paths.aclDeny, "acl-deny\n");
    chmodSync(paths.aclDeny, 0o644);
    execFileSync("chmod", ["+a", "everyone deny write", paths.aclDeny]);
  }

  const root = canSudoRoot();
  if (root.ok) {
    writeFileSync(paths.rootOwned, "root\n");
    chmodSync(paths.rootOwned, 0o644);
    if (typeof process.getuid !== "function" || process.getuid() !== 0) {
      execFileSync("sudo", ["-n", "chown", "0:0", paths.rootOwned]);
    }
  }
  return { paths, root };
}

function restoreFixture({ paths, root }) {
  try { chmodSync(paths.lockedDir, 0o755); } catch {}
  try { chmodSync(paths.osLocked, 0o644); } catch {}
  try { chmodSync(paths.chmodLift, 0o644); } catch {}
  if (process.platform === "darwin") {
    try { execFileSync("chflags", ["nouchg", paths.immutable]); } catch {}
    try { execFileSync("chmod", ["-N", paths.aclDeny]); } catch {}
  }
  if (root.ok && typeof process.getuid === "function" && process.getuid() !== 0) {
    try { execFileSync("sudo", ["-n", "chown", `${process.getuid()}:${process.getgid()}`, paths.rootOwned]); } catch {}
  }
}

async function openFile(tree, name, client = app) {
  const before = new Set((await client.filesFrames()).map((frame) => frame.id));
  if (!(await clickRow(tree, name))) return null;
  return until(async () => {
    for (const frame of await client.filesFrames()) {
      if (!before.has(frame.id) && await evaluate(frame, `Boolean(${editorLines})`)) return frame;
    }
    return null;
  });
}

// A real press in the visible editor arms autosave (FP23) and focuses Monaco for typing.
async function armAndType(page, pane, text) {
  if (!pane) return false;
  await markOwner(page, pane, "disk-perms-pane");
  const [offset, point] = await Promise.all([
    evaluate(page, `(() => { const r = ${ownerIframe("disk-perms-pane")}.getBoundingClientRect(); return { x: r.x, y: r.y }; })()`),
    evaluate(pane, `(() => { const r = ${editorLines}.getBoundingClientRect(); return { x: r.x + 8, y: r.y + 8 }; })()`),
  ]);
  await press(page, offset.x + point.x, offset.y + point.y);
  await type(pane, text);
  return true;
}

async function checkLockedRow(page, tree, name, filePath) {
  const before = digest(filePath);
  const pane = await openFile(tree, name);
  const shownText = pane && await waitFor(() => evaluate(pane, "document.body.innerText"), hasReadOnly, 5000);
  const opened = digest(filePath);
  const shownOk = Boolean(pane && hasReadOnly(shownText) && before && before === opened);
  verdict.say(`S-a read-only-shown ${name}`, shownOk, `sha256 before ${before}, after ${opened}`);

  const typed = await armAndType(page, pane, "x");
  await sleep(4000);
  const afterText = pane ? await evaluate(pane, "document.body.innerText").catch(() => "") : "";
  const after = digest(filePath);
  const noAllow = typeof afterText === "string" && !afterText.includes("Allow edits");
  const kept = Boolean(pane && typed && noAllow && opened && opened === after);
  verdict.say(`S-a refused-unchanged ${name}`, kept, `Allow edits ${!noAllow}, sha256 before ${opened}, after ${after}`);
}

async function checkOwnerSaves(page, tree, filePath) {
  const pane = await openFile(tree, "owner.txt");
  const before = digest(filePath);
  const typed = await armAndType(page, pane, "y");
  const saved = typed && await waitFor(async () => readFileSync(filePath, "utf8").includes("y"), Boolean, 4000);
  const after = digest(filePath);
  verdict.say("S-b owner-saves", Boolean(saved && before && after && before !== after), `sha256 before ${before}, after ${after}`);
  writeFileSync(filePath, "owner\n");
}

async function checkChmodLifts(page, tree, filePath) {
  const pane = await openFile(tree, "chmod-lift.txt");
  const lockedText = pane && await waitFor(() => evaluate(pane, "document.body.innerText"), hasReadOnly, 5000);
  const before = digest(filePath);
  // The tab hears the chmod through its folder watch; no focus trick (the header's middle is the launcher).
  chmodSync(filePath, 0o644);
  const liftedText = pane && await waitFor(() => evaluate(pane, "document.body.innerText"), (t) => typeof t === "string" && !hasReadOnly(t), 6000);
  const lifted = Boolean(liftedText && !hasReadOnly(liftedText));
  const typed = lifted && await armAndType(page, pane, "z");
  const saved = typed && await waitFor(async () => readFileSync(filePath, "utf8").includes("z"), Boolean, 4000);
  const after = digest(filePath);
  verdict.say("S-c chmod-lifts", Boolean(hasReadOnly(lockedText) && lifted && saved && before && after && before !== after),
    `lifted ${lifted}, saved ${Boolean(saved)}, sha256 before ${before}, after ${after}${lifted ? "" : `, pane says ${JSON.stringify(String(pane ? await evaluate(pane, "document.body.innerText").catch(() => "") : "").slice(-160))}`}`);
}

export { armAndType, digest, hasReadOnly, openFile, waitFor };

if (standalone) {
  const page = await app.appPage();
  if (!page) { console.error("no app://osionos page on this port"); process.exit(2); }

  const fixture = buildFixture();
  try {
    await showThisComputer(page);
    const tree = await until(async () => {
      for (const frame of await app.filesFrames()) {
        const text = await evaluate(frame, "document.body.innerText").catch(() => "");
        if (text.includes("owner.txt") && text.includes("os-locked.txt") && await evaluate(frame, 'Boolean(document.querySelector("[role=tree]"))')) return frame;
      }
      return null;
    });
    if (!tree) { console.error("no app://files tree lists the fixture"); process.exit(2); }

    await checkLockedRow(page, tree, "os-locked.txt", fixture.paths.osLocked);

    await clickRow(tree, "os-locked-dir");
    await until(() => evaluate(tree, 'document.body.innerText.includes("inside.txt")'));
    await checkLockedRow(page, tree, "inside.txt", fixture.paths.inside);

    for (const [name, filePath] of [["immutable.txt", fixture.paths.immutable], ["acl-deny.txt", fixture.paths.aclDeny]]) {
      if (process.platform === "darwin") await checkLockedRow(page, tree, name, filePath);
      else { skip(`S-a read-only-shown ${name}`, "macOS only"); skip(`S-a refused-unchanged ${name}`, "macOS only"); }
    }

    if (fixture.root.ok) await checkLockedRow(page, tree, "root-owned.txt", fixture.paths.rootOwned);
    else { skip("S-a read-only-shown root-owned.txt", fixture.root.reason); skip("S-a refused-unchanged root-owned.txt", fixture.root.reason); }

    await checkOwnerSaves(page, tree, fixture.paths.owner);
    await checkChmodLifts(page, tree, fixture.paths.chmodLift);
  } finally {
    restoreFixture(fixture);
  }
  verdict.end();
}
