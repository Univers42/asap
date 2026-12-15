// What the web tab preview smokes share: the CDP targets, an evaluator, the page's bridge call, a
// root granted on disk, and a token minted through the files frame's own fs op.
// Caveat: the root is added by writing main's roots file under the OS's default userData; a run
// with another --user-data-dir reads a different file and every check fails as "unknown root".
// Caveat: every wait polls every 250 ms up to its limit; a slower answer reads as absent.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CDP_HTTP, cdp, sleep } from "./smoke-cdp.mjs";

const FILES_PAGE = "app://files/index.html";
const ROOT_ID = "1b2c3d4e5f60718a";

export const allTargets = async () => (await (await fetch(`${CDP_HTTP}/json/list`)).json());
export const evaluator = (client) => async (expression) => (await client.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;
export const bridge = (call, ...args) => `window.osionosDesktop.browser.${call}(${args.map((a) => JSON.stringify(a)).join(", ")})`;

export async function waitFor(probe, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const value = await probe();
    if (value) return value;
  }
  return null;
}

// Where Electron keeps userData for productName "osionos" when no --user-data-dir is given.
function userData() {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "osionos");
  if (process.platform === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "osionos");
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "osionos");
}

/** Writes `files` ({ rel: content }) into a fresh folder and grants it as a root; `undo()` puts the
 *  roots file back as it was. */
export function grantFolder(files) {
  const dir = realpathSync(mkdtempSync(join(homedir(), "asap-preview-smoke-")));
  for (const [rel, content] of Object.entries(files)) writeFileSync(join(dir, rel), content);
  const store = join(userData(), "files-edition");
  const file = join(store, "folders.json");
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  let roots = [];
  try { roots = before ? JSON.parse(before).roots ?? [] : []; } catch { roots = []; }
  mkdirSync(store, { recursive: true, mode: 0o700 });
  const record = { id: ROOT_ID, realpath: dir, appOrigin: "app://files", addedAt: new Date().toISOString() };
  writeFileSync(file, JSON.stringify({ roots: [...roots.filter((r) => r?.id !== ROOT_ID), record] }));
  const undo = () => {
    if (before === null) unlinkSync(file); else writeFileSync(file, before);
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, undo };
}

// The files frame's own fs op: a session first, then one preview per file. Answers what the frame got.
export async function mint(rels) {
  const frame = await waitFor(async () => (await allTargets()).find((t) => t.url === FILES_PAGE), 15000);
  if (!frame) return { error: "no app://files frame is open" };
  const client = cdp(frame.webSocketDebuggerUrl);
  await client.ready;
  try {
    return await evaluator(client)(`(async () => {
      const call = (body) => fetch("app://files/api/fs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
      const hello = await call({ op: "hello" });
      if (!hello.ok) return { error: "hello " + JSON.stringify(hello) };
      const out = {};
      for (const rel of ${JSON.stringify(rels)}) out[rel] = await call({ op: "preview", session: hello.session, root: ${JSON.stringify(ROOT_ID)}, rel });
      if (Object.values(out).some((answer) => answer.error)) out.roots = await call({ op: "roots", session: hello.session });
      return out;
    })()`);
  } finally { client.close(); }
}

export async function openPreview(ctx, tab, url) {
  const answer = await ctx.inApp(bridge("openPreview", tab, url));
  const target = await waitFor(async () => (await allTargets()).find((t) => t.type === "page" && t.url === url), 15000);
  return { answer, target };
}
