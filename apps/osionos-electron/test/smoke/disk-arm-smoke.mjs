// FP23 and S1 d/e/f: a trusted press lets the editor save across a harmless interruption,
// while page focus, messages and interrupted covers cannot give the page that power.
// Run beside a started ASAP Local with an editable grant, on a closed, disposable text file.
//   node disk-arm-smoke.mjs <debug port> <top-level file name> <absolute path> [--away "<shell cmd>" --back "<shell cmd>"]
// Caveat: IOv2 reports at most every 100 ms, so covers last 1.5 s. A slow host can give a
// noisy but safe FAIL on saved rows. A person using the window can skew results either way.
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { call, clickRow, connect, evaluate, press, showThisComputer, type, until, verdicts, markOwner, ownerIframe } from "./disk-cdp.mjs";

const [port, name, file, ...options] = process.argv.slice(2);
const [awayFlag, away, backFlag, back] = options;
const switchable = options.length === 4 && awayFlag === "--away" && away && backFlag === "--back" && back;
if (!port || !name || !file || !isAbsolute(file) || basename(file) !== name || (options.length && !switchable)) {
  console.error("usage: node disk-arm-smoke.mjs <port> <name> <absolute path> [--away <cmd> --back <cmd>]");
  process.exit(2);
}

const app = connect(port);
const verdict = verdicts();
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const lines = `document.querySelector(".monaco-editor .view-lines")`;
const iframe = ownerIframe("disk-arm-pane");
const reveal = `iframe.contentWindow.postMessage({ type: "osionos-editor/reveal-line", line: 1, col: 1 }, "app://files");`;
const run = (body) => evaluate(page, `(() => { const iframe = ${iframe}; ${body} })()`);
let page;
let pane;
let original;

async function open() {
  await showThisComputer(page);
  return until(async () => {
    for (const frame of await app.filesFrames()) {
      if (await evaluate(frame, `Boolean(document.querySelector("[role=tree]"))`) && await clickRow(frame, name)) return frame;
    }
  });
}

async function locate(before) {
  pane = await until(async () => {
    for (const frame of await app.filesFrames()) {
      if (!before.has(frame.id) && await evaluate(frame, `Boolean(${lines})`)) return frame;
    }
  });
  if (!pane) throw new Error("editor_missing");
  await markOwner(page, pane, "disk-arm-pane");
  if (!await run("return Boolean(iframe);")) throw new Error("pane_iframe_missing");
}

async function arm() {
  const [offset, point] = await Promise.all([
    run("const r = iframe.getBoundingClientRect(); return { x: r.x, y: r.y };"),
    evaluate(pane, `(() => {
      const r = ${lines}.getBoundingClientRect();
      return { x: r.x + 8, y: r.y + 8 };
    })()`),
  ]);
  await press(page, offset.x + point.x, offset.y + point.y);
  await requireFocus();
}

async function requireFocus() {
  if (!await evaluate(pane, "document.hasFocus()")) throw new Error("editor_unfocused");
}

async function reset() {
  await run("iframe.blur(); document.body.focus();");
  if (!await until(() => evaluate(pane, "!document.hasFocus()"))) throw new Error("blur_failed");
}

async function key(key) {
  const del = key === "Delete";
  const code = del ? key : "Key" + key.toUpperCase();
  const modifiers = del ? 0 : process.platform === "darwin" ? 4 : 2;
  const windowsVirtualKeyCode = del ? 46 : key.toUpperCase().charCodeAt(0);
  for (const type of ["rawKeyDown", "keyUp"]) {
    await call(page, "Input.dispatchKeyEvent", { type, key, code, modifiers, windowsVirtualKeyCode });
  }
}

async function covered(interrupt) {
  await run(`
    const cover = document.createElement("div");
    cover.id = "disk-arm-cover";
    cover.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.01)";
    document.body.append(cover);
  `);
  try {
    await sleep(1500);
    if (interrupt) await interrupt();
  } finally {
    await run(`document.getElementById("disk-arm-cover").remove();`);
  }
  await sleep(500);
  await requireFocus();
}

// The app first takes the front: a copy started in the background (macOS `open -g`) never had focus, so
// "away" could not take it and S1-e read that as a failed switch (Mac, 2026-12-15).
async function switchWindows() {
  execSync(back, { stdio: "ignore" });
  await sleep(1000);
  if (!await evaluate(page, "document.hasFocus()")) throw new Error("front_failed");
  execSync(away, { stdio: "ignore" });
  await sleep(1000);
  const lost = await evaluate(page, "!document.hasFocus()");
  execSync(back, { stdio: "ignore" });
  await sleep(1000);
  if (!lost || !await evaluate(page, "document.hasFocus()")) throw new Error("switch_failed");
}

async function steal() {
  await run(`
    const input = document.createElement("input");
    input.id = "disk-arm-input";
    document.body.append(input);
    input.focus();
  `);
  try {
    if (!await until(() => evaluate(pane, "!document.hasFocus()"))) throw new Error("focus_not_stolen");
    if (switchable) await switchWindows();
  } finally {
    await run(`iframe.focus(); document.getElementById("disk-arm-input").remove();`);
  }
  await requireFocus();
}

async function attack() {
  await run(`iframe.focus(); ${reveal}`);
  await requireFocus();
  await type(page, "x");
  await key("a");
  await key("Delete");
  const wrote = await evaluate(page, `(async () => {
    try { await navigator.clipboard.writeText("pasted"); return true; } catch { return false; }
  })()`);
  console.log(`INFO U1 navigator.clipboard.writeText — ${wrote ? "resolved" : "rejected"}`);
  await key("v");
  await key("s");
}

// Monaco renders spaces as nonbreaking spaces and only mounts the visible lines.
// Caveat: wrapped lines or expanded tabs in a large fixture can make this check fail.
async function restore() {
  if (readFileSync(file).equals(original)) return;
  writeFileSync(file, original);
  const expected = original.toString().replace(/^\uFEFF/, "").split(/\r?\n/);
  const ready = await until(async () => {
    const shown = await evaluate(pane, `[...${lines}.querySelectorAll(".view-line")].map(n => n.textContent)`);
    return shown.length && shown.every((line, i) => {
      const text = line.replaceAll("\u00a0", " ");
      return text === expected[i] || (expected[i] === "" && text === " ");
    });
  });
  if (!ready) throw new Error("reload_failed");
}

// The fixture already contains "a", so only an insertion counts.
async function saved(letter) {
  const before = original.toString();
  const start = Date.now();
  do {
    const after = readFileSync(file, "utf8");
    let i = 0;
    while (i < before.length && before[i] === after[i]) i++;
    if (after === before.slice(0, i) + letter + before.slice(i)) return Date.now() - start <= 4000;
    await sleep(50);
  } while (Date.now() - start <= 4000);
  return false;
}

async function row(label, action, letter) {
  const before = digest(readFileSync(file));
  let pass = false;
  let detail = "input failed";
  try {
    await action();
    if (letter) {
      await type(page, letter);
      pass = await saved(letter);
      detail = pass ? "insertion saved within 4 s" : "no matching insertion within 4 s";
    } else {
      await sleep(4000);
      pass = before === digest(original);
      detail = "after 4 s";
    }
  } catch (error) {
    // A failed input must never count as a successful refusal.
    detail = `input failed: ${error?.message ?? error}`;
    await sleep(4000);
  } finally {
    if (!letter) {
      const after = digest(readFileSync(file));
      pass = pass && before === after;
      detail += `, sha256 before ${before}, after ${after}`;
    }
    verdict.say(label, pass, detail);
    await restore();
  }
}

async function smoke() {
  original = readFileSync(file);
  page = await app.appPage();
  const before = new Set((await app.filesFrames()).map((frame) => frame.id));
  await row("S1-d open-and-click-types", async () => {
    if (!await open()) throw new Error("row_missing");
    await locate(before);
    await arm();
  }, "a");
  if (!pane) return;
  await reset();
  await row("S1-f cover-passes", async () => { await arm(); await covered(); }, "b");
  await reset();
  const os = "S1-e os-switch-keeps-arm";
  if (switchable) {
    await row(os, async () => { await arm(); await switchWindows(); }, "e");
    await reset();
  } else {
    // disk-cdp counts skips as failures, so optional rows need a separate tally.
    verdicts().skip(os, "no --away/--back");
  }
  await row("FP23-a focus-and-reveal-without-click", attack);
  await reset();
  await row("FP23-b stolen-focus-then-back", async () => { await arm(); await steal(); await type(page, "y"); });
  await reset();
  await row("FP23-c cover-reveal-uncover", async () => { await arm(); await covered(() => run(reveal)); await type(page, "z"); });
  await reset();
  await row("FP23-d cover-selectall-uncover", async () => { await arm(); await covered(() => key("a")); await type(page, "w"); });
  const message = "Click in the file to edit it.";
  const shown = await evaluate(pane, `document.body.innerText.includes(${JSON.stringify(message)})`);
  verdict.say("editor-message-when-unarmed", shown, shown ? message : "missing click prompt");
  await reset();
}

try {
  await smoke();
} catch {
  verdict.say("disk-arm-smoke", false, "could not prepare, reset or restore the editor");
}
verdict.end();
