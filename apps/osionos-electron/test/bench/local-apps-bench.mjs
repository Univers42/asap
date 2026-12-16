// The cost of one marketplace call in the files edition as the stored apps grow (the cap in
// native/localApps.mjs cites these numbers). Usage: node test/bench/local-apps-bench.mjs "$PWD"
// from apps/osionos-electron, with the app checkout beside it.
import fs from "node:fs"; import path from "node:path"; import os from "node:os"; import { pathToFileURL } from "node:url";
const root = process.argv[2];
const rules = await import(pathToFileURL(path.join(root, "../osionos/app/scripts/bridge-custom-app-rules.mjs")).href);
const { createLocalApi } = await import(pathToFileURL(path.join(root, "native/localApi.mjs")).href);
for (const n of [500, 5000]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "la-bench-"));
  const api = createLocalApi({ session: { verify: () => true }, appsFiles: { file: path.join(dir, "apps.json"), installedFile: path.join(dir, "i.json"), maxApps: n + 100 }, rules });
  const call = (method, route, body) => api(new Request("app://osionos/api/marketplace/" + route, { method, headers: { authorization: "x" }, body: body && JSON.stringify(body) }));
  const row = await (await call("POST", "apps", { title: "A", custom: true, endpoints: [{ url: "http://127.0.0.1:8080", healthPath: "/health", label: "here" }, { url: "http://192.168.1.20" }] })).json();
  fs.writeFileSync(path.join(dir, "apps.json"), JSON.stringify(Array.from({ length: n }, (_, i) => ({ ...row, _id: "id-" + i }))));
  const time = async (fn, runs = 40) => { const t = []; for (let i = 0; i < runs; i++) { const s = performance.now(); await fn(i); t.push(performance.now() - s); } t.sort((a, b) => a - b); return `${t[Math.floor(runs / 2)].toFixed(2)} / ${t[Math.floor(runs * 0.95)].toFixed(2)}`; };
  console.log(n, "apps, file", (fs.statSync(path.join(dir, "apps.json")).size / 1024).toFixed(0), "KiB | list p50/p95 ms", await time(async () => (await call("GET", "apps")).json()), "| patch", await time((i) => call("PATCH", "apps/id-" + (n - 1), { title: "T" + i })), "| create", await time(() => call("POST", "apps", { title: "N", custom: true, launchUrl: "http://localhost:3000" })));
  fs.rmSync(dir, { recursive: true, force: true });
}
