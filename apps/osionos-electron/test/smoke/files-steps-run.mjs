// Run Task on a folder of this computer (ADR 0109 U4, workbench ruling WB43), in the packaged
// files edition, on the folder files-run-fixture.mjs wrote: the rail's More menu opens the Run
// panel, the Build folder lists its npm build task, a press asks main's box, and once Run is
// answered a new terminal tab runs `npm run build` in that folder, so out.txt appears there. Runs
// are repeated until the window holds 8 shells; the next one is refused with the terminal-full
// text and writes nothing.
// Every run goes through the page's own ticket path, before the host step takes the view's one ticket
// listener; the task shells are then exited, so the terminal checks that follow start from no shell.
// Caveat: "a new tab" is read as the view's rows showing the typed line and the dock showing
// Terminal, not as a tab count; the folder is proven by where out.txt lands, not by the tab's title.
// Each box is answered from its Cancel default (RUN_KEYS); a box whose focus order differs reads
// FAIL (no out.txt), never a pass.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { until } from "./machines-page.mjs";
import { FILES_PAGE } from "./machines-frames.mjs";
import { cdp, sleep } from "./smoke-cdp.mjs";
import { evaluator, terminalTarget } from "./terminal-view-check.mjs";
import { BUILD, BUILD_ROOT } from "./files-run-fixture.mjs";

const IFRAME = `document.querySelector('iframe[title="Tasks on this computer"]')`;
const MORE = `[...document.querySelectorAll("button[aria-label]")].find((b) => b.getAttribute("aria-label").startsWith("More"))`;
const EXPLORER = `document.querySelector('nav[aria-label="Activity rail"] button[aria-label="Explorer"]')`;
const MENU_ITEM = `[...document.querySelectorAll("[role=menuitem]")].find((n) => n.textContent.trim() === "Run")`;
const RUN = `document.querySelector(${JSON.stringify(`[aria-label="Run ${BUILD.task}"]`)})`;
const NOTICE = `document.querySelector("[data-run-notice]")?.textContent.trim() ?? null`;
const FULL = "8 terminals are already open in this window. Close one to open another.";
const OUT = join(BUILD_ROOT, BUILD.out);
// One shell per window slot, plus the run that must be refused.
const MAX_RUNS = 9;
// The exact line main's box shows and the ticket types (WB38 WB39).
const LINE = `npm run -- '${BUILD.task}'`;

const pickBuild = `(() => {
  const select = document.querySelector('select[name="run-folder"]');
  const option = [...(select?.options ?? [])].find((o) => o.textContent.trim().split("/").pop() === ${JSON.stringify(BUILD.label)});
  if (!option) return [...(select?.options ?? [])].map((o) => o.textContent.trim()).join(", ") || "no folder select";
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, option.value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()`;
const rowState = `({ button: ${RUN} ? { disabled: ${RUN}.disabled, title: ${RUN}.title } : null, notice: ${NOTICE} })`;
const outText = () => (existsSync(OUT) ? readFileSync(OUT, "utf8").trim() : null);

async function openPanel({ p, fr, say }) {
  await p.press(MORE);
  const picked = await until(() => p.evaluate(`Boolean(${MENU_ITEM})`), Boolean, 5000);
  if (picked) await p.press(MENU_ITEM);
  const frame = await fr.find((u) => u.startsWith(FILES_PAGE) && !u.includes("?machine="), `Boolean(document.querySelector("[data-run-view]"))`, 20_000);
  say("run-panel-opens", Boolean(frame), frame ? "More > Run framed the files page's Run view" : `menu item ${picked ? "pressed" : "not found"}, no [data-run-view] frame in 20 s`);
  return frame;
}

async function listsBuild({ fr, say }, frame) {
  // The folder select is drawn once main answers with the roots, which can be after the panel shows.
  const picked = await until(() => fr.evaluate(frame, pickBuild), (got) => got === true, 10_000);
  const state = await until(() => fr.evaluate(frame, rowState), (s) => s?.button?.title === "Run build", 20_000);
  const shown = state?.button ? "" : `; view ${JSON.stringify(String(await fr.evaluate(frame, `document.querySelector("[data-run-view]")?.innerText`)).slice(0, 300))}`;
  say("run-lists-npm-build", state?.button?.title === "Run build", `folder pick ${picked}; ${JSON.stringify(state)}${shown}`);
  return state?.button?.title === "Run build";
}

const ROWS = `[...document.querySelectorAll(".xterm-rows")].map((r) => r.innerText).join("\\n")`;
async function inView(work) {
  const target = await terminalTarget();
  if (!target) return null;
  const term = cdp(target.webSocketDebuggerUrl);
  await term.ready;
  try { return await work(term, evaluator(term)); } finally { term.close(); }
}
const viewRows = () => inView(async (_, inTerm) => String(await inTerm(ROWS)));

const DOCK_TAB = `document.querySelector('[data-dock-tab][aria-selected="true"]')?.getAttribute("data-dock-tab") ?? null`;

// The Run box's checkbox takes GTK's first focus, so Run sits two Tabs on, not YES_SECOND's one.
// Caveat: measured on xvfb's GTK only; a box that focuses Cancel first ends with the checkbox ticked
// and the box still up, which the notice verdicts then report as "notice null".
const RUN_KEYS = ["Tab", "Tab", "Return"];

// A press sent within about a second of the Run panel showing can reach no frame at all: measured on
// installed 0.6.86, the frame saw no pointerdown and sent no runTask, while the same press 2 s later
// ran. The pointer rests on Run until the frame reports it hovered, as a person's pointer does.
// Caveat: hover proves the frame takes pointer input, not that the button is still there for the press.
async function hoverReady(ctx, frame) {
  const spot = await ctx.fr.at(frame, IFRAME, RUN);
  if (!spot) return false;
  // Moved again on every poll: a move the frame missed is not replayed when it becomes ready.
  return until(async () => {
    await ctx.p.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: spot.x, y: spot.y });
    return ctx.fr.evaluate(frame, `Boolean(${RUN}?.matches(":hover"))`);
  }, Boolean, 5000);
}

// One press and one Run answer; the notice main's answer left in the view (a press clears the last one).
async function runOnce(ctx, frame) {
  await ctx.box.pace();
  rmSync(OUT, { force: true });
  // The row stays disabled until a real press arms the frame (LF31); the press lands on its plain label.
  if (await ctx.fr.evaluate(frame, `${RUN}?.disabled`)) {
    await ctx.fr.press(frame, IFRAME, `${RUN}?.closest("li")?.querySelector("span")`);
    await until(() => ctx.fr.evaluate(frame, `${RUN}?.disabled`), (d) => d === false, 5000);
  }
  await hoverReady(ctx, frame);
  await ctx.fr.press(frame, IFRAME, RUN);
  const boxName = await ctx.box.answer(RUN_KEYS);
  const notice = await until(() => ctx.fr.evaluate(frame, NOTICE), Boolean, 10_000);
  return { boxName, notice };
}

async function firstRun(ctx, frame) {
  const ran = await runOnce(ctx, frame);
  const out = await until(async () => outText(), (t) => t === BUILD.body, 15_000);
  ctx.say("wb43-run-writes-in-root", out === BUILD.body, `box ${JSON.stringify(ran.boxName)}, notice ${JSON.stringify(ran.notice)}, ${OUT} ${out === null ? "absent" : JSON.stringify(out)}`);
  const dock = await until(() => ctx.p.evaluate(DOCK_TAB), (tab) => tab === "terminal", 5000);
  const rows = await until(viewRows, (r) => r?.includes(LINE), 5000);
  const typed = Boolean(rows?.includes(LINE));
  ctx.say("wb43-run-opens-new-tab", typed && dock === "terminal", `dock tab ${JSON.stringify(dock)}; ${rows === null ? "no app://terminal view" : typed ? "the view's tab shows the typed line" : `rows ${JSON.stringify(rows.slice(-200))}`}`);
  await ctx.p.shot("run-task-terminal");
  return out === BUILD.body;
}

async function ninthIsFull(ctx, frame) {
  const seen = [];
  for (let run = 2; run <= MAX_RUNS; run++) {
    const { notice } = await runOnce(ctx, frame);
    seen.push(notice === FULL ? "full" : notice?.startsWith(`“${BUILD.task}” started`) ? "started" : JSON.stringify(notice));
    if (notice === FULL) break;
  }
  const full = seen.at(-1) === "full";
  const out = await until(async () => outText(), (t) => t !== null, 2000);
  ctx.say("wb43-ninth-terminal-is-full", full && out === null, `runs 2..: ${seen.join(", ")}; refused run's ${BUILD.out} ${out === null ? "absent" : JSON.stringify(out)}`);
}

// VS Code closes a terminal whose shell exits 0, so `exit` in the shown tab removes it, and the next
// tab is shown. Caveat: a shell that takes over 5 s to exit is counted as left open.
const SHELLS = `document.querySelectorAll(".xterm-helper-textarea").length`;
const FOCUS_SHOWN = `(() => { const t = [...document.querySelectorAll(".xterm-helper-textarea")].find((n) => n.getClientRects().length > 0); t?.focus(); return Boolean(t); })()`;
async function exitShells(ctx) {
  const left = await inView(async (term, inTerm) => {
    // WHY: the view drops every key for one second after the page asks it to show (ADR 0097).
    await sleep(1500);
    for (let count = await inTerm(SHELLS), tries = 0; count > 0 && tries < 12; tries++) {
      if (!(await inTerm(FOCUS_SHOWN))) break;
      await term.send("Input.insertText", { text: "exit" });
      for (const type of ["keyDown", "keyUp"]) await term.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : undefined });
      count = await until(() => inTerm(SHELLS), (n) => n < count, 5000);
    }
    return inTerm(SHELLS);
  });
  ctx.say("run-task-shells-exit", left === 0, `${left ?? "no app://terminal view"} shells left`);
}

// While the page still owns the ticket listener: every run goes through its ticket-to-tab path.
export async function stepsRun(ctx) {
  const frame = await openPanel(ctx);
  if (frame && (await listsBuild(ctx, frame)) && (await firstRun(ctx, frame))) await ninthIsFull(ctx, frame);
  if (await terminalTarget()) await exitShells(ctx);
  // The disk steps that follow look for the tree in the Explorer, which the Run panel replaced.
  await ctx.p.press(EXPLORER);
}
