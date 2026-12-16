// The Second Brain in the files edition: Home's "Second Brain" draws this workspace's pages
// from the local API (GET /api/graph/data, no server), a page mention is an edge, and leaving
// the view removes the engine's element, so the RAM budget read after it is taken with the
// graph closed.
// Caveat: the node and edge counts are read from the engine's own status line ("N n · E e"),
// so a release that rewords that line reads FAIL here (safe, a false alarm). "Gone" is the
// element leaving the page; its worker is not counted from outside.
// WHY it waits for an edge and not only for nodes: the status line counts what the view holds,
// and the view takes the nodes a frame or more before the edges (first run: "130 n · 0 e").
// WHY it opens the page again: the steps after this one press at points in the page's own layout.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "./smoke-cdp.mjs";

const pickHome = (label) => `(async () => {
  document.querySelector('button[aria-label="Home"]')?.click();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const item = [...document.querySelectorAll("[data-rail-home-menu] [role=menuitem]")].find((node) => node.textContent.trim() === ${JSON.stringify(label)});
  item?.click();
  return Boolean(item);
})()`;

const READ = `(() => {
  const element = document.querySelector("graph-studio");
  // The status line's own element: the whole root's text runs the legend's count into it
  // ("13" then "13 n" read as 1313 nodes).
  const counts = [...(element?.shadowRoot?.querySelectorAll("*") ?? [])].filter((node) => node.childElementCount === 0).map((node) => node.textContent.match(/^\\s*(\\d+) n · (\\d+) e\\b/)).find(Boolean);
  const refusal = [...document.querySelectorAll("main *")].find((node) => node.childElementCount === 0 && /could not load|unavailable/i.test(node.textContent))?.textContent ?? null;
  return { mounted: Boolean(element), nodes: counts ? Number(counts[1]) : null, edges: counts ? Number(counts[2]) : null, refusal };
})()`;

async function until(read, done, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await read();
    if (done(last)) return last;
    await sleep(250);
  }
  return last;
}

// evaluate(expression) runs in the app page; api is the signed-in session files-smoke.mjs made.
export async function stepsGraph({ evaluate, api, title, say }) {
  const linked = await evaluate(`(async () => {
    const response = await fetch("/api/pages", { method: "POST", headers: { authorization: "Bearer " + ${JSON.stringify(api.token)}, "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: ${JSON.stringify(api.workspaceId)}, title: "Graph source", content: [{ id: "g1", type: "paragraph", content: "points at [[page:" + ${JSON.stringify(api.pageId)} + "]]" }] }) });
    return response.status;
  })()`);
  const opened = await evaluate(pickHome("Second Brain"));
  const drawn = await until(() => evaluate(READ), (state) => Boolean(state?.refusal) || ((state?.nodes ?? 0) >= 2 && (state?.edges ?? 0) >= 1));
  say("second-brain-draws-the-workspace", opened === true && linked === 201 && drawn?.refusal === null && drawn?.nodes >= 2 && drawn?.edges >= 1,
    `page with a mention ${linked}; ${JSON.stringify(drawn)}`);
  // An open graph follows the pages: a page another program writes into the folder joins the
  // drawing with no reopening. The watcher tells the page store, the view asks again once the
  // pages have been quiet for 2.5 s, and loads because the graph it would draw has changed.
  const folder = api.localFolder && existsSync(api.localFolder) ? api.localFolder : null;
  if (folder === null) say("second-brain-follows-a-page-written-outside", true, "NOT JUDGED: the workspace folder is not readable from this driver");
  else {
    writeFileSync(join(folder, "Graph latecomer.omd"), `# Graph latecomer\n\njoins late, points at [[page:${api.pageId}]]\n`);
    const followed = await until(() => evaluate(READ), (state) => (state?.nodes ?? 0) > (drawn?.nodes ?? Infinity), 30000);
    say("second-brain-follows-a-page-written-outside", followed?.nodes === drawn?.nodes + 1 && followed?.edges > drawn?.edges,
      `${drawn?.nodes} n, ${drawn?.edges} e while open -> ${JSON.stringify(followed)}`);
  }
  await evaluate(pickHome("Dashboard"));
  const left = await until(() => evaluate(READ), (state) => state?.mounted === false, 8000);
  say("second-brain-closed-leaves-no-engine", left?.mounted === false, JSON.stringify(left));
  await evaluate(`[...document.querySelectorAll("body *")].find((node) => node.childElementCount === 0 && node.textContent.trim() === ${JSON.stringify(title)})?.click()`);
}
