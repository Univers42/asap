// Source Control on a folder of this computer (ADR 0109 U3, workbench ruling WB24-WB36), in the
// packaged files edition, on the repository files-scm-fixture.mjs wrote: the rail's More menu
// opens the panel, the Repo folder lists its one modified file and its branch, a press on the file
// shows its diff, and with ASAP_GIT_WRITE=1 (native-smoke.sh files) a press stages it, a typed
// message commits it once main's box is answered, and git's own log then holds that subject.
// Last, no git run main made carried a network subcommand (WB35).
// Caveat: the no-network check reads the argv /usr/bin/git recorded (git-argv-recorder.sh); a git
// started by another path would not be seen, so the check also requires that runs were recorded.
// The folder is picked by setting the <select>'s value and sending change, not by a mouse pick
// from the native drop-down, which CDP cannot draw.
import { readFileSync } from "node:fs";
import { until } from "./machines-page.mjs";
import { FILES_PAGE } from "./machines-frames.mjs";
import { YES_SECOND } from "./machines-boxes.mjs";
import { ARGV_LOG, REPO, lastSubject } from "./files-scm-fixture.mjs";

const IFRAME = `document.querySelector('iframe[title="Source control on this computer"]')`;
const MORE = `[...document.querySelectorAll("button[aria-label]")].find((b) => b.getAttribute("aria-label").startsWith("More"))`;
const MENU_ITEM = `[...document.querySelectorAll("[role=menuitem]")].find((n) => n.textContent.trim() === "Source Control")`;
const FILE = `document.querySelector(${JSON.stringify(`[data-scm-file="${REPO.file}"]`)})`;
const STAGED = `document.querySelector(${JSON.stringify(`[data-scm-group="staged"] [data-scm-file="${REPO.file}"]`)})`;
const STAGE = `document.querySelector(${JSON.stringify(`[aria-label="Stage ${REPO.file}"]`)})`;
const MESSAGE = `document.querySelector('textarea[name="scm-commit-message"]')`;
const COMMIT = `[...document.querySelectorAll("[data-scm-commit] button")].find((b) => b.textContent.trim() === "Commit")`;
const CLOSE_DIFF = `[...document.querySelectorAll("[data-scm-diff] button")].find((b) => b.textContent.trim() === "Close")`;
const SUBJECT = "Smoke commit from Source Control";
const NETWORK = new Set(["fetch", "push", "pull", "ls-remote", "clone", "remote", "submodule"]);

const pickRepo = `(() => {
  const select = document.querySelector('select[name="scm-folder"]');
  const option = [...(select?.options ?? [])].find((o) => o.textContent.trim().split("/").pop() === ${JSON.stringify(REPO.label)});
  if (!option) return [...(select?.options ?? [])].map((o) => o.textContent.trim()).join(", ") || "no folder select";
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, option.value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()`;
const panelState = `({
  branch: document.querySelector("[data-scm-branch]")?.textContent.trim() ?? null,
  files: [...document.querySelectorAll("[data-scm-file]")].map((n) => n.closest("[data-scm-group]")?.dataset.scmGroup + ":" + n.dataset.scmFile),
  notice: document.querySelector("[data-scm-notice]")?.textContent.trim() ?? null,
  refusal: document.querySelector("[data-scm-view] > p[role=status]:not([data-scm-notice])")?.textContent.trim() ?? null,
})`;

async function openPanel({ p, fr, say }) {
  await p.press(MORE);
  const picked = await until(() => p.evaluate(`Boolean(${MENU_ITEM})`), Boolean, 5000);
  if (picked) await p.press(MENU_ITEM);
  const frame = await fr.find((u) => u.startsWith(FILES_PAGE) && !u.includes("?machine="), `Boolean(document.querySelector("[data-scm-view]"))`, 20_000);
  say("scm-panel-opens", Boolean(frame), frame ? "More > Source Control framed the files page's Source Control view" : `menu item ${picked ? "pressed" : "not found"}, no [data-scm-view] frame in 20 s`);
  return frame;
}

// The view is drawn before main answers its roots request, and the folder <select> only then: a
// pick made at once finds no select under load, and the view settles on the first root instead.
async function readRepo({ fr, say }, frame) {
  const picked = await until(() => fr.evaluate(frame, pickRepo), (r) => r === true, 10_000);
  const state = await until(() => fr.evaluate(frame, panelState), (s) => s?.files.includes(`changes:${REPO.file}`), 10_000);
  say("scm-lists-modified-file", state?.files.includes(`changes:${REPO.file}`) === true, `folder pick ${picked}; ${JSON.stringify(state)}`);
  say("scm-shows-branch", state?.branch?.includes(REPO.branch) === true, `branch "${state?.branch}"`);
  await fr.press(frame, IFRAME, FILE);
  const diff = await until(() => fr.evaluate(frame, `document.querySelector(${JSON.stringify(`[data-scm-diff="${REPO.file}"]`)})?.textContent ?? null`), (t) => t?.includes("changed by the smoke"), 8000);
  say("scm-diff-opens", diff?.includes("changed by the smoke") === true, diff ? `${diff.length} chars, holds the added line` : "no diff section in 8 s");
}

async function typeMessage(ctx, frame) {
  await ctx.fr.press(frame, IFRAME, MESSAGE);
  await frame.session.send("Input.insertText", { text: SUBJECT }).catch(() => undefined);
  let value = await ctx.fr.evaluate(frame, `${MESSAGE}?.value`);
  if (value !== SUBJECT) { await ctx.c.send("Input.insertText", { text: SUBJECT }); value = await ctx.fr.evaluate(frame, `${MESSAGE}?.value`); }
  return value;
}

// What the panel and the page looked like when a write press did nothing: the buttons, IOv2 inside, and what the page draws over the frame.
// Caveat: one observer entry and four corner points, read after the press; a cover that came and went is not named.
const V2 = `new Promise((done) => { const o = new IntersectionObserver(([e]) => { o.disconnect(); done({ visible: e.isVisible, w: Math.round(e.intersectionRect.width), h: Math.round(e.intersectionRect.height) }); }, { trackVisibility: true, delay: 100 }); o.observe(document.querySelector("[data-scm-view]") ?? document.body); })`;
const BUTTONS = `({ stage: ${STAGE} ? { disabled: ${STAGE}.disabled, title: ${STAGE}.title } : null, commit: ${COMMIT}?.title ?? null })`;
const COVERS = `(() => { const f = ${IFRAME}; if (!f) return null; const r = f.getBoundingClientRect(); return { rect: [r.x, r.y, r.width, r.height].map(Math.round), at: [[r.x + 2, r.y + 2], [r.right - 3, r.y + 2], [r.x + 2, r.bottom - 3], [r.right - 3, r.bottom - 3]].map(([x, y]) => { const n = document.elementFromPoint(x, y); return n === f ? "frame" : n ? n.tagName + "." + String(n.className).slice(0, 40) : null; }) }; })()`;
async function pressState({ p, fr }, frame) {
  const inside = await fr.evaluate(frame, V2).catch((e) => String(e));
  return { panel: await fr.evaluate(frame, panelState), buttons: await fr.evaluate(frame, BUTTONS), inside, page: await p.evaluate(COVERS) };
}

async function writeRepo(ctx, frame) {
  const { fr, box, say } = ctx;
  await fr.press(frame, IFRAME, STAGE);
  const staged = await until(() => fr.evaluate(frame, `Boolean(${STAGED})`), Boolean, 8000);
  say("scm-stage-lands", staged === true, staged ? `${REPO.file} listed under staged` : JSON.stringify(await pressState(ctx, frame)));
  const typed = await typeMessage(ctx, frame);
  await box.rested();
  await fr.press(frame, IFRAME, COMMIT);
  const boxName = await box.answer(YES_SECOND);
  const subject = await until(async () => { try { return lastSubject(); } catch { return null; } }, (s) => s === SUBJECT, 8000);
  say("scm-commit-lands", subject === SUBJECT, `message "${typed}", box ${boxName ?? "none"}, git log -1: "${subject}"`);
  // The open diff takes the history's place until it is closed.
  await fr.press(frame, IFRAME, CLOSE_DIFF);
  const logged = await until(() => fr.evaluate(frame, `document.querySelector("[data-scm-log]")?.textContent ?? ""`), (t) => t.includes(SUBJECT), 5000);
  say("scm-log-shows-commit", logged?.includes(SUBJECT) === true, logged ? `${logged.slice(0, 120)}` : "no history section");
}

function noNetwork({ say }) {
  const runs = readFileSync(ARGV_LOG, "utf8").split("\n").filter(Boolean).map((line) => line.split("\t").filter(Boolean));
  const subcommand = (argv) => argv.find((arg, i) => !arg.startsWith("-") && argv[i - 1] !== "-C" && argv[i - 1] !== "-c");
  const network = runs.filter((argv) => NETWORK.has(subcommand(argv)));
  const seen = [...new Set(runs.map(subcommand))].join(" ");
  say("wb35-no-network-argv", runs.length > 0 && network.length === 0, `${runs.length} git runs (${seen}), ${network.length} network${network.length ? `: ${network.slice(0, 3).map((a) => a.join(" ")).join(" | ")}` : ""}`);
}

export async function stepsScm(ctx) {
  const frame = await openPanel(ctx);
  if (!frame) return;
  await readRepo(ctx, frame);
  if (process.env.ASAP_GIT_WRITE === "1") await writeRepo(ctx, frame);
  else ctx.info("scm-write", "ASAP_GIT_WRITE is not 1: stage and commit not driven");
  noNetwork(ctx);
}
