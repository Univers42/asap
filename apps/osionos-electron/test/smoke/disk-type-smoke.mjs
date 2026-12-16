// ADR 0118 retired the arm gate: on the installed app, keys typed into a local file land and
// save with no arm press — after a press, after the page moves focus into the frame, under a
// cover, after an app switch away and back, and after the launcher closes with Escape (T7).
// The page keeps the focus it takes from the file.
// T7 and T8 (a menubar menu closed with Escape) guard asap #284: the page, not the frame, hands
// typing back.
// Run beside a started ASAP Local with an editable grant, on a closed, disposable text file
// containing "a".
//   node disk-type-smoke.mjs <debug port> <top-level file name> <absolute path> [--away "<shell cmd>" --back "<shell cmd>"]
// On 0.6.75 (gate still in) T2, T3 and the old T5 (stolen-focus-then-back) fail and T1, T4 pass
// (Linux Xvfb, 2026-12-15), so those rows catch the gate; T6 passed there too and proves nothing
// alone. 0.6.81 had a give-back that failed the new T5 14/20; 0.6.80 0/20.
// T7 fails on 0.6.82 (Linux Xvfb, 2026-12-16): the launcher closed and the letter never landed.
// Caveat: a saved row waits 4 s for the autosave debounce, so a slow host can give a noisy but
// safe FAIL. A person using the window can skew results either way.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { call, clickRow, connect, evaluate, markOwner, ownerIframe, press, showThisComputer, type, until, verdicts } from "./disk-cdp.mjs";

const [port, name, file, ...options] = process.argv.slice(2);
const [awayFlag, away, backFlag, back] = options;
const switchable = options.length === 4 && awayFlag === "--away" && away && backFlag === "--back" && back;
if (!port || !name || !file || !isAbsolute(file) || basename(file) !== name || (options.length && !switchable)) {
  console.error("usage: node disk-type-smoke.mjs <port> <name> <absolute path> [--away <cmd> --back <cmd>]");
  process.exit(2);
}

const app = connect(port);
const verdict = verdicts();
const lines = `document.querySelector(".monaco-editor .view-lines")`;
const iframe = ownerIframe("disk-type-pane");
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
  await markOwner(page, pane, "disk-type-pane");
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

async function covered(interrupt) {
  await run(`
    const cover = document.createElement("div");
    cover.id = "disk-type-cover";
    cover.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.01)";
    document.body.append(cover);
  `);
  try {
    await sleep(1500);
    if (interrupt) await interrupt();
  } finally {
    await run(`document.getElementById("disk-type-cover").remove();`);
  }
  await sleep(500);
  await requireFocus();
}

// The app first takes the front: a copy started in the background (macOS `open -g`) never had focus, so
// "away" could not take it and the switch read as failed (Mac, 2026-12-15).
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

// 0.6.81's give-back inside the frame stole focus from a page input, so the launcher lost keys
// to the file; T5 guards the regression by watching that the page keeps the focus it takes.
// Caveat: a give-back later than the 1 s watch window escapes this row.
async function pageKeepsFocus() {
  const label = "T5 page-keeps-focus";
  let pass = true;
  let detail = "page input kept focus in 10/10 cycles";
  for (let cycle = 1; cycle <= 10 && pass; cycle++) {
    try {
      await reset();
      await arm();
      await run(`
        const input = document.createElement("input");
        input.id = "disk-type-input";
        document.body.append(input);
        input.focus();
      `);
      if (!await until(() => evaluate(pane, "!document.hasFocus()"))) throw new Error("input never took focus");
      for (let ms = 100; ms <= 1000 && pass; ms += 100) {
        await sleep(100);
        if (await evaluate(pane, "document.hasFocus()")) {
          pass = false;
          detail = `frame took focus back in cycle ${cycle} at ${ms} ms`;
        } else if (!await evaluate(page, `document.activeElement === document.getElementById("disk-type-input")`)) {
          pass = false;
          detail = `page input lost focus in cycle ${cycle} at ${ms} ms`;
        }
      }
    } catch (error) {
      pass = false;
      detail = `input failed: ${error?.message ?? error}`;
    } finally {
      await run(`document.getElementById("disk-type-input")?.remove();`);
    }
  }
  verdict.say(label, pass, detail);
}

async function key(target, name, code, keyCode) {
  for (const phase of ["keyDown", "keyUp"]) {
    await call(target, "Input.dispatchKeyEvent", { type: phase, key: name, code, windowsVirtualKeyCode: keyCode });
  }
}

async function launcherReturnsTyping() {
  await arm();
  const trigger = `document.querySelector('[aria-haspopup="dialog"][aria-keyshortcuts="Control+K Meta+K"]')`;
  const point = await evaluate(page, `(() => {
    const r = ${trigger}?.getBoundingClientRect();
    return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (!point) throw new Error("launcher_trigger_missing");
  await press(page, point.x, point.y);
  const inert = `${trigger}?.hasAttribute("inert")`;
  if (!await until(() => evaluate(page, inert))) throw new Error("launcher_not_open");
  await key(page, "Escape", "Escape", 27);
  // A missing trigger cannot confirm that the launcher closed.
  if (!await until(() => evaluate(page, `${inert} === false`))) throw new Error("launcher_not_closed");
  await type(page, "f");
}

// The menubar opened by a real press from the file, closed with Escape: typing goes back to the file.
async function menuEscapeReturnsTyping() {
  await arm();
  const trigger = `[...document.querySelectorAll("[data-menu-trigger]")].find((b) => b.textContent.trim() === "Edit")`;
  const point = await evaluate(page, `(() => {
    const r = ${trigger}?.getBoundingClientRect();
    return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (!point) throw new Error("menu_trigger_missing");
  await press(page, point.x, point.y);
  const expanded = `${trigger}?.getAttribute("aria-expanded") === "true"`;
  if (!await until(() => evaluate(page, expanded))) throw new Error("menu_not_open");
  await key(page, "Escape", "Escape", 27);
  if (!await until(() => evaluate(page, `!(${expanded})`))) throw new Error("menu_not_closed");
  await type(page, "g");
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

// The letter is typed inside the action: T3 must type while the cover is still up.
async function row(label, action, letter) {
  let pass = false;
  let detail = "input failed";
  try {
    await action();
    pass = await saved(letter);
    detail = pass ? "insertion saved within 4 s" : "no matching insertion within 4 s";
  } catch (error) {
    // A failed input must never count as a save.
    detail = `input failed: ${error?.message ?? error}`;
    await sleep(4000);
  } finally {
    verdict.say(label, pass, detail);
    await restore();
  }
}

async function smoke() {
  original = readFileSync(file);
  page = await app.appPage();
  const before = new Set((await app.filesFrames()).map((frame) => frame.id));
  await row("T1 press-then-type", async () => {
    if (!await open()) throw new Error("row_missing");
    await locate(before);
    await arm();
    await type(page, "b");
  }, "b");
  if (!pane) return;
  await reset();
  // Before ADR 0118 the gate refused this page-driven focus; the reveal now focuses the editor itself.
  await row("T2 page-focus-types", async () => {
    await run(`iframe.focus(); ${reveal}`);
    await requireFocus();
    await type(page, "c");
  }, "c");
  await reset();
  await row("T3 cover-passes", async () => { await arm(); await covered(() => type(page, "d")); }, "d");
  await reset();
  const awayRow = "T4 away-and-back";
  if (switchable) {
    await row(awayRow, async () => { await arm(); await switchWindows(); await type(page, "e"); }, "e");
    await reset();
  } else {
    // disk-cdp counts skips as failures, so optional rows need a separate tally.
    verdicts().skip(awayRow, "no --away/--back");
  }
  await pageKeepsFocus();
  await reset();
  await row("T7 launcher-returns-typing", launcherReturnsTyping, "f");
  await reset();
  await row("T8 menu-escape-returns-typing", menuEscapeReturnsTyping, "g");
  await reset();
  // The gate's click prompt was the visible sign of its read-only lock; its return means a gate came back.
  const message = "Click in the file to edit it.";
  const prompt = `document.body.innerText.includes(${JSON.stringify(message)})`;
  const shown = (await evaluate(pane, prompt)) || (await evaluate(page, prompt));
  verdict.say("T6 no-read-only-message", !shown, shown ? "the click-to-edit prompt is shown" : "no click prompt in the pane or the page");
  await reset();
}

try {
  await smoke();
} catch {
  verdict.say("disk-type-smoke", false, "could not prepare, reset or restore the editor");
}
verdict.end();
