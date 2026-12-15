// HL9 E2 in the real app: a live preview of a granted folder reloads on each of 10 saves within 1 s
// of the write, and lands back on the scroll position the reader left it at (HL10). Each save is a
// temp-then-rename, the way the editor saves, so the watcher sees the same events as a real save.
// Caveat: "reloaded" is read as the new marker in the page, polled every 25 ms; a save that lands in
// the last 25 ms reads up to 25 ms late, so the 1 s bound is over-reported by at most that much.
// Caveat: saves are 1 s apart, above the reload gate's 300 ms; a faster storm is the unit tests' job
// (test/preview-reload-gate.test.js), so a regression that only shows under a storm passes here.
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cdp, sleep } from "./smoke-cdp.mjs";
import { allTargets, bridge, evaluator, waitFor } from "./web-tab-preview-kit.mjs";

export const E2_CHECKS = ["web-tab-preview-e2-reloads-under-1s", "web-tab-preview-e2-keeps-scroll"];
export const E2_FILE = "live.html";
const SAVES = 10;
const BOUND_MS = 1000;
const SCROLL_Y = 1500;

const page = (n) => `<!doctype html><title>live</title><p id=m>save ${n}</p><div style="height:6000px"></div>\n`;

export const e2Files = () => ({ [E2_FILE]: page(0) });

function save(dir, n) {
  const temp = join(dir, `.${E2_FILE}.tmp`);
  writeFileSync(temp, page(n));
  renameSync(temp, join(dir, E2_FILE));
}

async function reloadMs(read, dir, n) {
  const start = Date.now();
  save(dir, n);
  for (const end = start + 3000; Date.now() < end; await sleep(25)) {
    if (await read(`document.getElementById("m")?.textContent === "save ${n}"`).catch(() => false)) return Date.now() - start;
  }
  return null;
}

/** Opens `url` as a live preview in `tab`, saves 10 times, and says both verdicts. */
export async function checkLiveReload(ctx, tab, url, dir) {
  const answer = await ctx.inApp(bridge("openPreview", tab, url, { live: true }));
  const target = await waitFor(async () => (await allTargets()).find((t) => t.type === "page" && t.url === url), 15000);
  if (answer?.ok !== true || !target) throw new Error(`the live page did not open: ${JSON.stringify(answer)}`);
  const view = cdp(target.webSocketDebuggerUrl);
  await view.ready;
  try {
    const read = evaluator(view);
    await waitFor(() => read(`document.readyState === "complete"`), 10000);
    // The reader's scroll is set until it reads back, so a page still settling cannot turn a
    // missed scrollTo into a scroll-keep failure; `before` says what each reload started from.
    const start = await waitFor(() => read(`(window.scrollTo(0, ${SCROLL_Y}), Math.round(scrollY) === ${SCROLL_Y})`).catch(() => false), 5000);
    const box = await read("[innerWidth, innerHeight, document.documentElement.scrollHeight, document.visibilityState].join(' ')").catch((e) => e.message);
    const times = [];
    const scrolls = [];
    const before = [];
    for (let n = 1; n <= SAVES; n += 1) {
      before.push(await read("Math.round(scrollY)").catch(() => null));
      times.push(await reloadMs(read, dir, n));
      scrolls.push(await waitFor(async () => {
        const y = await read("Math.round(scrollY)").catch(() => null);
        return y === SCROLL_Y ? y : null;
      }, BOUND_MS) ?? await read("Math.round(scrollY)").catch(() => null));
      await sleep(1000);
    }
    ctx.say(times.every((ms) => ms !== null && ms < BOUND_MS), E2_CHECKS[0], `reload ms per save ${JSON.stringify(times)}`);
    ctx.say(scrolls.every((y) => y === SCROLL_Y), E2_CHECKS[1], `scrollY after each reload ${JSON.stringify(scrolls)}, before ${JSON.stringify(before)}, want ${SCROLL_Y}, view ${box}${start ? "" : " (the first scroll never read back)"}`);
  } finally { view.close(); }
}
