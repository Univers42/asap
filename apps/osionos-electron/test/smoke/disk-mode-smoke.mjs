// Use a fresh editable grant with closed tabs and a disposable parent for the two outside files.
// The commands must wait for the native box and choose button two (yes) or one (no).
// Caveat: slow dialog automation, folder watches or autosaves can miss the polling deadlines.
import { exec, execFileSync } from "node:child_process";
import { chmodSync, linkSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { call, clickRow, connect, evaluate, markOwner, ownerIframe, press, showThisComputer, sleep, type, until, verdicts } from "./disk-cdp.mjs";
import { armAndType, digest, hasReadOnly, openFile, waitFor } from "./disk-perms-smoke.mjs";

const [port, root, yesFlag, yes, noFlag, no, ...extra] = process.argv.slice(2);
if (!port || !root || !isAbsolute(root) || yesFlag !== "--box-yes" || !yes || noFlag !== "--box-no" || !no || extra.length) {
  console.error("usage: node disk-mode-smoke.mjs <port> <absolute fixture dir> --box-yes CMD --box-no CMD");
  process.exit(2);
}

const mac = process.platform === "darwin";
const LINK_OUT = "This link points outside the folder, so ASAP does not follow it.";
const app = connect(port);
const verdict = verdicts();
const paths = (names) => names.map((name) => join(root, name));
const [locked, group, folder, inside, link, outside, hard, other, git, config, dirty, acl] = paths([
  "mode-444.txt", "mode-664.txt", "in-555", "in-555/inside.txt", "link-out.txt", "../outside-444.txt",
  "hard-out.txt", "../outside-hard.txt", ".git", ".git/config", "dirty.txt", "acl-444.txt",
]);
const created = [];
const unavailable = new Map();
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const mode = (file) => mac ? run("stat", "-f", "%Lp", file) : run("stat", "-c", "%a", file);
const contents = (file) => readFileSync(file, "utf8");
let page, tree, deny;

function make(file, bits = 0o444) {
  // Exclusive creation protects existing parent files and repository metadata.
  writeFileSync(file, "", { flag: "wx" });
  created.push(file);
  chmodSync(file, bits);
}

function setup(file, build) {
  try { build(); }
  catch (error) { unavailable.set(file, "fixture unavailable (" + (error.code || "setup failed") + ")"); }
}

function buildFixture() {
  setup(locked, () => make(locked));
  setup(group, () => make(group, 0o664));
  setup(dirty, () => make(dirty, 0o644));
  setup(inside, () => {
    mkdirSync(folder);
    created.push(folder);
    make(inside);
    chmodSync(folder, 0o555);
  });
  setup(link, () => {
    make(outside);
    symlinkSync(outside, link);
  });
  setup(hard, () => {
    make(other);
    linkSync(other, hard);
    created.push(hard);
  });
  setup(config, () => {
    mkdirSync(git);
    created.push(git);
    make(config);
  });
  if (mac) setup(acl, () => {
    make(acl);
    const entry = userInfo().username + " deny write";
    run("chmod", "+a", entry, acl);
    deny = entry;
  });
}

function restore() {
  function attempt(file, action) {
    try { action(); }
    catch {
      console.error("Could not restore " + file);
      process.exitCode = 1;
    }
  }
  if (deny) attempt(acl, () => run("chmod", "-a", deny, acl));
  // chmod follows symlinks. Restore their targets directly.
  for (const file of created) attempt(file, () => chmodSync(file, statSync(file).mode | 0o200));
}

class Skip extends Error {}
class Failure extends Error {}
function check(ok, why) {
  if (!ok) throw new Failure(why);
}

function snapshot(files) {
  return files.map((file) => {
    try { return file + "=" + mode(file); }
    catch { return file + "=unavailable"; }
  }).join(", ");
}

async function row(id, files, test) {
  const before = snapshot(files);
  let detail = "ok";
  let result = "PASS";
  try {
    if (id === "M2b" && !mac) throw new Skip("macOS only");
    if (unavailable.has(files[0])) throw new Skip(unavailable.get(files[0]));
    if (!tree) throw new Skip("app or fixture tree unavailable");
    detail = await test() || detail;
  } catch (error) {
    result = error instanceof Skip ? "SKIP" : "FAIL";
    detail = error instanceof Skip || error instanceof Failure ? error.message : "CDP or fixture operation failed";
  }
  const after = snapshot(files);
  if (result === "PASS" && (before.includes("=unavailable") || after.includes("=unavailable"))) {
    result = "SKIP";
    detail = "stat unavailable";
  }
  detail += "; before " + before + "; after " + after;
  if (result === "SKIP") verdict.skip(id, detail);
  else verdict.say(id, result === "PASS", detail);
}

const label = (name) => `[...document.querySelectorAll("[role=tree] *")].filter(
  node => node.textContent.trim() === ${JSON.stringify(name)}).pop()`;
const control = (selector, text) => `[...document.querySelectorAll('${selector}')].find(
  node => node.getClientRects().length && node.innerText.trim() === ${JSON.stringify(text)})`;
const button = control("button", "Make writable…");
const menu = control('[role="menuitem"], button', "Make file read-only");
const body = (pane) => evaluate(pane, "document.body.innerText");

async function locate() {
  page = await app.appPage();
  if (!page) return null;
  await showThisComputer(page);
  return until(async () => {
    for (const frame of await app.filesFrames()) {
      if (await evaluate(frame, `Boolean(${label("mode-444.txt")} && ${label("mode-664.txt")})`).catch(() => false)) return frame;
    }
  });
}

async function open(file) {
  if (!await until(() => evaluate(tree, `Boolean(${label(basename(file))})`))) throw new Skip("tree row hidden");
  const pane = await openFile(tree, basename(file), app);
  check(pane, "editor did not open");
  return pane;
}

async function bar(pane, offered = true) {
  const text = await until(() => body(pane), hasReadOnly);
  check(hasReadOnly(text), "read-only bar missing");
  const present = () => evaluate(pane, `Boolean(${button})`);
  if (offered) check(await until(present), "Make writable… missing");
  else check(!await present(), "unexpected Make writable…");
  return text;
}

async function answer(pane, command) {
  check(await evaluate(pane, `(() => {
    const b = ${button};
    if (!b || b.disabled) return false;
    b.click();
    return true;
  })()`), "cannot press Make writable…");
  try { await promisify(exec)(command, { timeout: 15000 }); }
  catch { throw new Skip("native box command unavailable or failed"); }
}

async function unlock(pane, file, expected) {
  await answer(pane, yes);
  check(await until(async () => mode(file) === expected), "expected mode " + expected);
  check(await until(async () => {
    const text = await body(pane);
    return typeof text === "string" && !hasReadOnly(text) && !await evaluate(pane, `Boolean(${button})`);
  }), "tab did not unlock");
}

// The press lands on the explorer's empty space: on a row it would open that file, and openFile
// waits for a new pane.
async function armTree() {
  await markOwner(page, tree, "disk-mode-tree");
  const [offset, point] = await Promise.all([
    evaluate(page, `(() => { const r = ${ownerIframe("disk-mode-tree")}.getBoundingClientRect(); return { x: r.x, y: r.y }; })()`),
    evaluate(tree, `(() => {
      const area = document.querySelector("[data-files-explorer]").getBoundingClientRect();
      const x = area.x + area.width / 2;
      for (let y = area.bottom - 4; y > area.y; y -= 8) {
        const hit = document.elementFromPoint(x, y);
        if (hit && !hit.closest("[role=treeitem], button, a, input, textarea, [role=menuitem]")) return { x, y };
      }
      return null;
    })()`),
  ]);
  check(point, "no empty explorer space to press");
  await press(page, offset.x + point.x, offset.y + point.y);
}

async function lock(file, expected) {
  await armTree();
  check(await evaluate(tree, `(() => {
    const node = ${label(basename(file))};
    if (!node) return false;
    const r = node.getBoundingClientRect();
    node.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, button: 2, clientX: r.x + 2, clientY: r.y + 2
    }));
    return true;
  })()`), "missing tree row");
  check(await until(() => evaluate(tree, `Boolean(${menu})`)), "Make file read-only missing");
  await evaluate(tree, `(${menu}).click()`);
  // An unexpected confirmation would block the change because no box command runs here.
  check(await until(async () => mode(file) === expected), "expected " + expected + " without confirmation");
}

async function roundTrip() {
  const pane = await open(locked);
  await bar(pane);
  await answer(pane, no);
  await bar(pane);
  check(await until(() => evaluate(pane, `Boolean((${button}) && !(${button}).disabled)`)), "Cancel did not re-enable button");
  check(mode(locked) === "444", "Cancel changed mode");
  await unlock(pane, locked, "644");
  const before = digest(locked);
  await armAndType(page, pane, "x");
  check(before && await waitFor(async () => contents(locked).includes("x"), Boolean, 4000), "save missing");
  const after = digest(locked);
  check(after && before !== after && mode(locked) === "644", "save or mode mismatch");
  return "Cancel 444, unlocked 644, sha256 changed";
}

async function blocked(file, target = file) {
  if (file === config || file === inside) {
    const dir = file === config ? ".git" : "in-555";
    if (!await clickRow(tree, dir)) throw new Skip(dir + " hidden in tree");
  }
  if (file === link) {
    // A link that leaves the folder says so in the tree and opens no tab, not even one that cannot read it
    // (#264: 0.6.84 opened "This file could not be read", which a wait for editor lines took for no tab).
    const before = (await app.filesFrames()).length;
    check(await clickRow(tree, basename(file)), "link row missing");
    const said = await until(() => evaluate(tree, `document.querySelector("[role=alert]")?.innerText ?? null`), (text) => text?.includes(LINK_OUT));
    check(said?.includes(LINK_OUT), "notice " + JSON.stringify(said ?? null));
    await sleep(1000);
    check((await app.filesFrames()).length === before, "a tab opened for the link");
    check(mode(target) === "444", "target mode changed");
    return "says it leaves the folder, opens no tab; target 444";
  }
  const text = await bar(await open(file), false);
  if (file === inside) {
    check(text.includes("Your system does not let you change this file."), "OS sentence missing");
    check(mode(folder) === "555", "folder mode changed");
  }
  check(mode(target) === "444" && mode(file) === "444", "file mode changed");
}

async function buffered() {
  const pane = await open(dirty);
  await armAndType(page, pane, "x");
  check(await waitFor(async () => contents(dirty) === "x", Boolean, 4000), "initial save missing");
  // "y" goes in before the lock, inside the 1.2 s autosave wait: a locked tab is read-only, as VS
  // Code's readonlyFromPermissions makes it, so a keystroke after the lock never reaches the buffer.
  // Caveat: a lock slower than 1.2 s lets "y" save first, and the row then fails as "locked bytes changed".
  await armAndType(page, pane, "");
  for (const event of ["keyDown", "keyUp"]) {
    await call(pane, "Input.dispatchKeyEvent", { type: event, key: "End", code: "End", windowsVirtualKeyCode: 35 });
  }
  await type(pane, "y");
  await lock(dirty, "444");
  await bar(pane);
  // Caveat: a stalled autosave can delay the refusal beyond this debounce window.
  await sleep(1600);
  check(contents(dirty) === "x", "locked bytes changed");
  await answer(pane, yes);
  check(await waitFor(async () => contents(dirty).endsWith("xy"), Boolean, 4000), "buffer did not save within 4 s");
  check(mode(dirty) === "644", "wrong restored mode");
}

async function denied() {
  const pane = await open(acl);
  const before = await bar(pane);
  await answer(pane, yes);
  // Caveat: localized refusal copy may evade this English text check.
  check(await until(async () => (await body(pane)).split("\n").some((line) =>
    !before.split("\n").includes(line) && /denied|refused|cannot|could not|couldn.t|still|permission|does not let/i.test(line))),
    "no new refusal line");
  check(mode(acl) === "444" && run("ls", "-le", acl).includes(deny), "mode or deny ACL changed");
}

try {
  buildFixture();
  tree = await locate().catch(() => null);
  await row(mac ? "M1" : "L1", [locked], roundTrip);
  await row("L2", [group], async () => {
    await lock(group, "464");
    const pane = await open(group);
    await bar(pane);
    await unlock(pane, group, "664");
    return "464 without confirmation, restored 664";
  });
  await row("L4", [link, outside], () => blocked(link, outside));
  await row("L5", [hard, other], () => blocked(hard, other));
  await row("L6", [inside, folder], () => blocked(inside));
  await row("L8", [config], () => blocked(config));
  await row("L9", [dirty], buffered);
  await row("M2b", [acl], denied);
} finally {
  restore();
}
if (process.exitCode) verdict.say("cleanup", false, "fixture restoration failed");
verdict.end();
