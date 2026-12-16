// The Second Brain's graph route at the rows ceiling (ruling embedded-brain-board, EB3): N pages
// of MENTIONS inline mentions each, written by the app's codec, then GET /api/graph/data asked of
// the local API as the app asks it, with the folder watcher attached as the app attaches it:
// RUNS times over unchanged pages, then CHANGES times each right after one page was saved.
//   node test/bench/graph-bench.mjs [N=20000] [work dir under /mnt/storage or $TMPDIR]
// Caveat: one process on one disk, and the answer is read into a string here, which the app does
// in its renderer; the time is the main-process half only (build, serialise), measured around the
// handler. A page tree two levels deep, so parent edges exist without deep folders.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const MENTIONS = 5;
const RUNS = 30;
const CHANGES = 10;
const native = new URL("../../native/", import.meta.url);
const codec = await import(new URL(".generated/omdCodec.mjs", native));

// The pages are written by a child process, so its garbage is not in the store's RSS.
if (process.argv[2] === "--write") { writePages(process.argv[3], Number(process.argv[4])); process.exit(0); }
const N = Number(process.argv[2] || 20_000);
const home = mkdtempSync(join(process.argv[3] || tmpdir(), "graph-bench-"));
const root = join(home, "Documents", "ASAP", "Graph");
mkdirSync(root, { recursive: true });
if (spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--write", root, String(N)], { stdio: "inherit" }).status !== 0) throw new Error("writing the pages failed");

function writePages(root, N) {
  for (let i = 0; i < N; i++) {
    const dir = join(root, `set ${i % 100}`);
    if (i < 100) mkdirSync(dir, { recursive: true });
    const mentions = Array.from({ length: MENTIONS }, (_, k) => `[[page:page-${(i * 7 + k * 131 + 1) % N}]]`).join(" ");
    const page = { _id: `page-${i}`, title: `page ${i}`, content: [{ id: "b1", type: "paragraph", content: `note ${i} links ${mentions}` }] };
    writeFileSync(join(dir, `page ${i}.omd`), codec.pageToFile(page));
  }
}
await sleep(2100); // past the 2 s racy-clean window, as a folder opened after its last edit

const { createLocalSession } = await import(new URL("localSession.mjs", native));
const { openRegistry } = await import(new URL("localWorkspaces.mjs", native));
const { createLocalApi } = await import(new URL("localApi.mjs", native));
const configPath = join(home, "userData", "workspaces.json");
mkdirSync(join(home, "userData"), { recursive: true });
writeFileSync(configPath, JSON.stringify({ ownerId: "00000000-0000-4000-8000-0000000000aa", ownerName: "Owner", workspaces: [{ id: "00000000-0000-4000-8000-0000000000bb", name: "Graph", slug: "graph", dir: root, createdAt: "2026-12-16T00:00:00.000Z" }] }));
const registry = openRegistry({ configPath, base: join(home, "Documents", "ASAP"), codec, trash: async () => {} });
const session = createLocalSession({ ownerId: registry.ownerId, workspaces: registry.list });
const api = createLocalApi({ session, registry, pagesToGraph: codec.pagesToGraph });
const consumed = await (await api(new Request("app://osionos/api/auth/bridge/consume", { method: "POST", body: JSON.stringify({ token: session.handoffToken() }) }))).json();
const authorization = `Bearer ${consumed.session.accessToken}`;
const ask = () => api(new Request("app://osionos/api/graph/data?scope=account", { headers: { authorization } }));
const save = (i) => api(new Request(`app://osionos/api/pages/page-${i}`, { method: "PATCH", headers: { authorization }, body: JSON.stringify({ title: `page ${i} saved` }) }));
const stopWatching = registry.watch(() => {});
await sleep(300);

const quantile = (xs, q) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(q * xs.length))];
const rssMiB = () => process.memoryUsage().rss / 1048576;
const before = rssMiB();
const first = performance.now();
let text = await (await ask()).text();
const coldMs = performance.now() - first;
const afterFirst = rssMiB();
const ms = [];
for (let i = 0; i < RUNS; i++) {
  const s = performance.now();
  const response = await ask();
  ms.push(performance.now() - s);
  text = await response.text();
  await sleep(1);
}
const changed = [];
for (let i = 0; i < CHANGES; i++) {
  if ((await save(i)).status !== 200) throw new Error("saving a page failed");
  const s = performance.now();
  const response = await ask();
  changed.push(performance.now() - s);
  text = await response.text();
  await sleep(1);
}
stopWatching();
const graph = JSON.parse(text);
const f = (x) => x.toFixed(0);
console.log(JSON.stringify({
  n: N, mentionsPerPage: MENTIONS, nodes: graph.nodes.length, edges: graph.edges.length, truncated: graph.truncated === true,
  bytes: Buffer.byteLength(text),
  firstAskMs: f(coldMs),
  askMs: { p50: f(quantile(ms, 0.5)), p95: f(quantile(ms, 0.95)), max: f(Math.max(...ms)) },
  askAfterSaveMs: { p50: f(quantile(changed, 0.5)), max: f(Math.max(...changed)) },
  rssMiB: { beforeFirstAsk: f(before), afterFirstAsk: f(afterFirst), afterRuns: f(rssMiB()) },
}));
rmSync(home, { recursive: true, force: true });
