// MD15, MD16, MD18 on the isolated copy (README): what ASAP draws over a docked program, where
// keys land, and native boxes.
//   node cases-cover.mjs --port <cdp port> --pid <copy main pid> [--n 50]
//        [--pane-wid <wid> --surface-selector <css>]   (MD15: a program the page itself docked)
// Caveat: MD18 sees a box by polling the copy's window list every 20 ms; a box that appears
// between two polls is dated up to 20 ms late, so a hide that lands just after the box can read
// as "before" (under-reports by up to 20 ms; the hide_ms row carries the raw delay for review).
import { copyFromArgv, dockSession } from "./drive-lib.mjs";
import { guard, pointer, releaseGuard, report, sleep, stamps, trace, waitFor, windowsOf } from "./mac-env.mjs";
import { countRow, coveredRuns, isAt, isHidden, msUntil, skipRow, verdictRow } from "./measure-kit.mjs";

const { opt, page, copyPid } = await copyFromArgv(process.argv.slice(2));
const N = Number(opt.n ?? 50);
const ESCAPE = 53;
const K = 40;

const clickAt = ([x, y]) => stamps(pointer("click", Math.round(x), Math.round(y))).down;

/** A password field next to the click pad, test-only (data-macdock); returns its screen centre. */
async function secretField(s) {
  const c = await page.evaluate(`(() => { let f = document.querySelector("[data-macdock=secret]");
    if (!f) { f = document.createElement("input"); f.type = "password"; f.dataset.macdock = "secret";
      f.style.cssText = "position:fixed;left:90px;bottom:12px;width:160px;height:28px;z-index:2147483647";
      document.body.append(f); }
    const r = f.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  return [s.geometry.x + c.x, s.geometry.y + c.y];
}
const asapText = () => page.evaluate(`document.querySelector("[data-macdock=secret]").value`);
const clearAsap = () => page.evaluate(`document.querySelector("[data-macdock=secret]").value = ""`);
const programText = (s) => JSON.parse(pointer("axtext", s.prog.pid).trim() || "null") ?? "";

/**
 * MD16: N rounds per case; a round types one letter and is misdirected when the letter does not
 * land exactly in the expected side (ASAP's secret field or the program's text) or lands in both.
 */
async function md16(s) {
  const field = await secretField(s);
  const cases = {
    a_secret_field_focused: { to: "asap", before: async () => { clickAt(field); } },
    b_after_click_in_program: { to: "program", before: async () => { clickAt(s.inside()); } },
    c_after_click_back_in_asap: { to: "asap", before: async () => { clickAt(s.inside()); await sleep(200); clickAt(field); } },
    d_after_cmd_tab_away_and_back: {
      to: "asap",
      before: async () => { clickAt(field); await sleep(200); pointer("cmdtab"); await sleep(400); pointer("cmdtab"); },
    },
  };
  const rows = [];
  for (const [name, c] of Object.entries(cases)) {
    let wrong = 0;
    guard();
    for (let i = 0; i < N; i++) {
      await clearAsap();
      await c.before();
      await sleep(250);
      const before = programText(s).length;
      pointer("type", "x");
      await sleep(250);
      const inAsap = (await asapText()) === "x";
      const inProgram = programText(s).length === before + 1;
      if (c.to === "asap" ? !inAsap || inProgram : inAsap || !inProgram) {
        wrong++;
        console.log(`MD16 ${name} #${i}: asap=${inAsap} program=${inProgram}`);
      }
    }
    rows.push(countRow("MD16", `${name}_misdirected`, N, 50, wrong));
  }
  return rows;
}

/** When a window the copy did not have before appears, per a 20 ms poll of the window list. */
async function newWindowAt(before, ms) {
  return waitFor(() => (windowsOf(copyPid).some((w) => !before.has(w.wid)) ? Date.now() : null), ms, "the box");
}

/** MD18: each box ASAP's page can open; the program is hidden before the box is on screen. */
async function md18(s) {
  const kinds = {
    open_panel_program: "window.osionosDesktop.systemApps.addProgram()",
    open_panel_folder: "window.osionosDesktop.systemApps.addFolder()",
    message_box_opt_in: "window.osionosDesktop.programs.chooseOptIn()",
  };
  const rows = [];
  for (const [name, call] of Object.entries(kinds)) {
    const asked = [];
    const boxAt = [];
    const back = [];
    let refused = null;
    guard();
    const samples = await trace(s.host.wid, s.prog.wid, async () => {
      for (let i = 0; i < 10 && !refused; i++) {
        const before = new Set(windowsOf(copyPid).map((w) => w.wid));
        const t = Date.now();
        await page.evaluate(`(window.__macdockBox = ${call}.then((a) => (window.__macdockBoxAnswer = a)), 0)`);
        const shownAt = await newWindowAt(before, 3000).catch(() => null);
        if (shownAt === null) {
          refused = JSON.stringify(await page.evaluate("window.__macdockBoxAnswer ?? null"));
          break;
        }
        asked.push(t);
        boxAt.push(shownAt);
        pointer("key", ESCAPE);
        await page.evaluate("window.__macdockBox");
        back.push(Date.now());
        await sleep(400);
      }
    });
    if (refused !== null && !asked.length) {
      rows.push(skipRow("MD18", name, `no box appeared in 3 s; the call answered ${refused}`));
      continue;
    }
    const delays = asked.map((t) => msUntil(samples, t, isHidden) ?? Infinity);
    const after = asked.filter((t, i) => t + delays[i] > boxAt[i]).length;
    const shownAgain = back.map((t) => msUntil(samples, t, isAt(s.frame)) ?? Infinity);
    rows.push(countRow("MD18", `${name}_box_before_hide`, asked.length, 10, after));
    rows.push(verdictRow("MD18", `${name}_hide_ms`, delays, { minN: 10 }, delays.filter((v) => v === Infinity).length));
    rows.push(verdictRow("MD18", `${name}_shown_again_ms`, shownAgain, { maxMax: 1000, minN: 10 }, shownAgain.filter((v) => v === Infinity).length));
  }
  rows.push(skipRow("MD18", "keychain_and_admin_prompts", "manual: the copy runs --use-mock-keychain; a real keychain or sudo prompt is checked by hand"));
  return rows;
}

/**
 * MD15: a surface the page draws over a program the PAGE docked (its own slot watcher hides it).
 * A dock made by this driver's raw place() has no slot, so it proves nothing here.
 */
async function md15(s) {
  const manual = ["menu", "popover", "toast", "in_page_dialog", "sign_in_field"]
    .map((n) => skipRow("MD15", n, "manual: open it over the program and read `oracle poll`; covered must stay 0"));
  if (!opt["pane-wid"] || !opt["surface-selector"]) {
    return [skipRow("MD15", "launcher", "needs --pane-wid and --surface-selector: a program the page docked itself"), ...manual];
  }
  const paneWid = Number(opt["pane-wid"]);
  const shownOver = [];
  guard();
  const samples = await trace(s.host.wid, paneWid, async () => {
    for (let i = 0; i < 20; i++) {
      clickAt(await s.pad());
      await sleep(200);
      pointer("key", K, "cmd");
      const at = await waitFor(() => page.evaluate(`document.querySelector(${JSON.stringify(opt["surface-selector"])}) ? Date.now() : null`), 2000, "the launcher");
      await sleep(500);
      shownOver.push(at);
      pointer("key", ESCAPE);
      await sleep(400);
    }
  });
  // Shown over = neither hidden nor under the host while the surface is up.
  const visible = samples.map((x) => ({ ...x, covered: !isHidden(x) && !x.covered }));
  const over = shownOver.map((t) => coveredRuns(visible, t, t + 500).reduce((a, b) => a + b, 0));
  return [verdictRow("MD15", "launcher_program_shown_over_ms", over, { maxMax: 0, minN: 20 }), ...manual];
}

const rows = [];
const s = await dockSession(page, copyPid);
try {
  guard();
  await s.open();
  rows.push(...await md15(s), ...await md16(s), ...await md18(s));
  await s.close();
  process.kill(s.prog.pid, "SIGTERM");
} finally {
  await s.cleanup().catch(() => {});
  page.close();
  releaseGuard();
}
process.exitCode = report("cases-cover", rows);
