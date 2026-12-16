// The machine page step of the machines smoke (BF31–BF43): Studio's site/index.html opened from the
// Explorer shows its source in the editor (ADR 0113, amended 2026-12-15); its "Open Preview to the Side"
// item lands it in the web tab with its stylesheet, script and image read from the machine, and
// the page cannot climb out of its own folder — a ../ the browser folds and an encoded one main
// decodes both answer 404, while a sibling asset of the page answers 200.
// Caveat: the web tab is found as the first DevTools target whose URL starts asap-preview:// and
// ends with the page's name; a second web tab on the same name would be read instead (none is
// opened by this smoke). Its own 404s are this step's and are not added to the totals' HTTP list.
// Caveat: BD6 turns the web tab off under --no-sandbox, which is how the container runs the app;
// there the preview item must say web tabs are off and the render checks SKIP. A sandboxed
// run (the installed app, test/smoke/machine-html-latency-probe.mjs) is where they really run.
import { CDP_HTTP, cdp } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { FILES_PAGE, machineIframe, tabTitles, treeRow } from "./machines-frames.mjs";
import { browserFacts } from "./web-tab-procs.mjs";
import { offeredVerdict } from "./web-tab-rules.mjs";
import { SITE_DIR, SITE_PAGE, SITE_PARENT_FILE } from "./machines-fixture.mjs";
import { rows } from "./machines-steps-folder.mjs";
import { chooseItem, openMenu } from "./machines-tree.mjs";

const PREVIEW = "asap-preview://";
const LOOK = `(async () => {
  const status = async (path) => (await fetch(path, { cache: "no-store" })).status;
  const img = document.getElementById("i");
  return {
    color: getComputedStyle(document.getElementById("p") ?? document.body).color,
    script: document.documentElement.dataset.js ?? null,
    image: img?.complete ? img.naturalWidth : null,
    sibling: await status("css/a.css"),
    folded: await status("../${SITE_PARENT_FILE}"),
    encoded: await status("..%2F${SITE_PARENT_FILE}"),
  };
})()`;

const webTab = async () => {
  const list = await (await fetch(`${CDP_HTTP}/json`)).json();
  return list.find((target) => target.url.startsWith(PREVIEW) && target.url.endsWith(`/${SITE_PAGE}`)) ?? null;
};

async function openPage(ctx) {
  const { fr, studio, say } = ctx;
  const iframe = machineIframe(studio);
  const tree = await fr.find((u) => u === `${FILES_PAGE}?machine=${studio}`, `Boolean(${treeRow(SITE_DIR)})`, 10_000);
  if (!tree) {
    say("machine-page-row-listed", false, `no Studio tree lists ${SITE_DIR}/`);
    return false;
  }
  if (!(await fr.evaluate(tree, rows))?.includes(SITE_PAGE)) await fr.press(tree, iframe, `${treeRow(SITE_DIR)}?.querySelector("div")`);
  const listed = await until(() => fr.evaluate(tree, rows), (l) => l?.includes(SITE_PAGE), 8000);
  if (!listed) {
    say("machine-page-row-listed", false, `${SITE_DIR}/ did not list ${SITE_PAGE}`);
    return false;
  }
  ctx.pressedAt = await fr.press(tree, iframe, `${treeRow(SITE_PAGE)}?.querySelector("div")`);
  ctx.rowsAfterPress = await fr.evaluate(tree, rows).catch(() => null);
  ctx.siteTree = tree;
  return true;
}

// Monaco draws a space as U+00A0, so the probe reads a run of the page's first line that has none.
const SOURCE = `[...document.querySelectorAll(".view-line")].some((n) => n.textContent.includes("<title>machine"))`;

// The click shows the page's source in its own pane frame and opens no web tab. The first open over SFTP
// took over 10 s in run 3 (2026-12-15), so the wait is 20 s.
async function sourceOpened(ctx) {
  const { fr, p, say } = ctx;
  const pane = await fr.find((u) => u.startsWith(`${FILES_PAGE}?machine=`), SOURCE, 20_000);
  const web = await webTab();
  say("machine-page-opens-as-source", Boolean(pane) && !web, pane ? `the pane shows the source; web tab ${web?.url ?? "none"}` : `no pane shows the source within 20 s; tabs ${JSON.stringify(await p.evaluate(tabTitles))}; pressed ${JSON.stringify(ctx.pressedAt)}, rows then ${JSON.stringify(ctx.rowsAfterPress)}`);
  await p.screen("machine-page-source");
}

async function previewFromMenu(ctx) {
  const iframe = machineIframe(ctx.studio);
  const opened = await openMenu(ctx, ctx.siteTree, iframe, `${treeRow(SITE_PAGE)}?.querySelector("div")`);
  if (opened) await chooseItem(ctx, ctx.siteTree, iframe, "Open Preview to the Side");
  return Boolean(opened);
}

// BD6: no web tab, so the preview item tells the Explorer why, in main's words.
async function noticeInstead(ctx, evidence) {
  const { fr, p, say } = ctx;
  const line = await until(() => fr.evaluate(ctx.siteTree, `document.body.innerText.includes("Web tabs are turned off")`), Boolean, 10_000);
  say("machine-page-notice-without-web-tab", Boolean(line), `${evidence}; preview item ${line ? "says web tabs are off" : "said nothing within 10 s"}`);
  await p.screen("machine-page-notice");
  for (const name of ["machine-page-renders-with-its-assets", "machine-page-cannot-climb-out"]) ctx.skip(name, `off under --no-sandbox (BD6): ${evidence}`);
}

export async function stepsWeb(ctx) {
  const { p, say } = ctx;
  if (!ctx.studio) return say("machine-page-steps", false, "no ready machine from step c");
  // The page opens before browserFacts() attaches to the browser endpoint: in the other order the
  // tree presses did not open the page (runs 3 and 4, 2026-12-15); cause not isolated.
  if (!(await openPage(ctx))) return undefined;
  await sourceOpened(ctx);
  if (!(await previewFromMenu(ctx))) return say("machine-page-preview-menu", false, `no row menu on ${SITE_PAGE}`);
  const offered = await p.evaluate(`typeof window.osionosDesktop?.browser?.open === "function"`);
  const rule = offeredVerdict({ offered, noSandbox: (await browserFacts()).noSandbox, tour: false });
  if (rule.exempt) return noticeInstead(ctx, rule.evidence);
  const target = await until(webTab, Boolean, 15_000);
  if (!target) {
    await p.screen("machine-page-missing");
    const urls = (await (await fetch(`${CDP_HTTP}/json`)).json()).map((t) => `${t.type}:${t.url.slice(0, 90)}`);
    return say("machine-page-opens-in-the-web-tab", false, `no ${PREVIEW} target ending /${SITE_PAGE} within 15 s; targets ${urls.join(" | ")}`);
  }
  const view = cdp(target.webSocketDebuggerUrl);
  try {
    await view.ready;
    const read = async () => (await view.send("Runtime.evaluate", { expression: LOOK, awaitPromise: true, returnByValue: true })).result?.result?.value;
    const seen = await until(read, (s) => s?.script === "ran" && s.image === 1, 10_000) ?? await read();
    say("machine-page-renders-with-its-assets", seen?.color === "rgb(1, 2, 3)" && seen.script === "ran" && seen.image === 1 && seen.sibling === 200, `css colour ${seen?.color}, script ${seen?.script}, image width ${seen?.image}, css/a.css ${seen?.sibling}`);
    say("machine-page-cannot-climb-out", seen?.folded === 404 && seen.encoded === 404, `../${SITE_PARENT_FILE} ${seen?.folded}, ..%2F${SITE_PARENT_FILE} ${seen?.encoded}`);
    await p.screen("machine-page");
  } finally {
    view.close();
  }
}
