// ADR 0113 BF3 in the real app: clicking a file in the Explorer of a "This computer" folder opens a PDF
// (whatever the case of its extension) in the web tab, on an asap-preview:// URL, and no file tab. Enter on a
// focused row does the same. An HTML page opens as its source instead, in a file tab and no web tab (ADR 0113,
// amended 2026-12-15). Each file tab frames app://files/index.html, so a file tab shows up as one more target
// at that URL: the count is the evidence.
// Caveat: the click and the key are DOM events sent inside the frame, not OS input; a bug only in
// how the OS delivers a real click is not caught here. Every wait polls every 250 ms up to its limit.
import { cdp, sleep, CDP_HTTP } from "./smoke-cdp.mjs";

const FILES_PAGE = "app://files/index.html";
export const CLICK_CHECKS = ["web-tab-click-pdf", "web-tab-click-upper-pdf", "explorer-click-html-opens-source", "web-tab-enter-pdf"];
const CASES = [
  { rel: "doc.pdf", check: "web-tab-click-pdf", how: "click" },
  { rel: "UPPER.PDF", check: "web-tab-click-upper-pdf", how: "click" },
  { rel: "page.html", check: "explorer-click-html-opens-source", how: "click", source: true },
  { rel: "enter.pdf", check: "web-tab-enter-pdf", how: "enter" },
];

const targets = async () => (await (await fetch(`${CDP_HTTP}/json/list`)).json());
const fileFrames = async () => (await targets()).filter((t) => t.url === FILES_PAGE).length;
const previewOf = async (name, seen) => (await targets()).find((t) => t.type === "page" && !seen.has(t.id) && t.url.startsWith("asap-preview://") && t.url.endsWith(`/${encodeURIComponent(name)}`));

async function waitFor(probe, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const value = await probe();
    if (value) return value;
  }
  return null;
}

// "This computer" starts collapsed in a fresh profile, and a frame with no height draws no rows (the
// tree is virtualized), so the section opens first, as a person would.
const OPEN_THIS_COMPUTER = `(() => {
  const toggle = [...document.querySelectorAll('[aria-expanded="false"]')].find((e) => /This computer/.test(e.textContent ?? ""));
  if (toggle) toggle.click();
  return toggle ? "opened" : "already open or absent";
})()`;

// The Explorer is the files frame that shows the granted folder's rows; reloaded once so a folder
// granted after start is listed.
async function explorerWith(rel) {
  const why = [];
  for (const frame of (await targets()).filter((t) => t.url === FILES_PAGE)) {
    const client = cdp(frame.webSocketDebuggerUrl);
    await client.ready;
    const ask = async (expression) => (await client.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;
    const has = () => ask(`Boolean(document.querySelector(${JSON.stringify(`[role=treeitem][data-rel="${rel}"]`)}))`);
    if (await has()) return { client, ask };
    await ask("location.reload(), true").catch(() => {});
    if (await waitFor(has, 10000)) return { client, ask };
    why.push(await ask(`innerHeight + "px: " + document.body.innerText.replace(/\\s+/g, " ").slice(0, 160)`).catch((e) => e.message));
    client.close();
  }
  return { missing: why.join(" | ") || "no app://files frame" };
}

// Enter acts on the row React marked focused, which it sets on focus: the key waits two frames, as a
// person's key press comes well after the focus.
const act = (rel, how) => `(async () => {
  const row = document.querySelector(${JSON.stringify(`[role=treeitem][data-rel="${rel}"]`)});
  if (!row) return "no row";
  if (${JSON.stringify(how)} === "enter") {
    row.focus();
    // A window without OS focus (the macOS runner) moves document.activeElement but fires no focus
    // event, so React never records the row: the event is sent as the OS would have.
    if (!document.hasFocus()) row.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    for (let i = 0; i < 2; i += 1) await new Promise((r) => requestAnimationFrame(r));
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  } else {
    row.firstElementChild.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true, cancelable: true }));
  }
  return "sent";
})()`;

/** Runs the click checks against the granted folder `dir`'s rows; `ctx.say(ok, name, evidence)`. */
export async function checkExplorerClicks(ctx) {
  const opened = await ctx.inApp(OPEN_THIS_COMPUTER);
  const explorer = await explorerWith("doc.pdf");
  if (explorer.missing) {
    for (const { check } of CASES) ctx.say(false, check, `This computer ${opened}; no frame lists doc.pdf: ${explorer.missing}`);
    return;
  }
  try {
    for (const { rel, check, how, source = false } of CASES) {
      const before = await fileFrames();
      const seen = new Set((await targets()).map((t) => t.id));
      const sent = await explorer.ask(act(rel, how));
      const preview = source ? null : await waitFor(() => previewOf(rel, seen), 15000);
      if (source) await waitFor(async () => (await fileFrames()) > before, 15000);
      await sleep(1000);
      const after = await fileFrames();
      const stray = source ? await previewOf(rel, seen) : null;
      ctx.say(sent === "sent" && (source ? !stray && after === before + 1 : Boolean(preview) && after === before), check,
        `${how} ${rel}: ${sent}; web tab ${(preview ?? stray)?.url ?? "none"}; file frames ${before} -> ${after}`);
    }
  } finally { explorer.client.close(); }
}
