// asap #239 row: an open file tab follows its file through Ctrl+X on its row and Ctrl+V on a folder of
// the same root. The tab keeps what was typed just before the cut, never says the file was deleted or
// moved away, and its next save lands at the new path. Run beside a started ASAP Local whose root
// `dir` is granted with edits on:
//   node cut-tab-row.mjs <port> <absolute dir>
// The row writes cut-tab.txt and the folder cut-into/ in `dir`, and removes both after.
// Caveat: the keys are CDP key events sent after a real press on the row, so they reach the tree the
// way a person's keys do. The menu's Cut and Paste are not pressed here (the paste smoke covers them).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { call, connect, evaluate, markOwner, ownerIframe, press, showThisComputer, sleep, until, verdicts } from "./disk-cdp.mjs";
import { armAndType, openFile, waitFor } from "./disk-perms-smoke.mjs";

const GONE = "This file was deleted or moved away";
const NAME = "cut-tab.txt";
const INTO = "cut-into";
// CDP modifier bits: 2 is Ctrl, 4 is Cmd (the Explorer reads Cmd on macOS).
const COMMAND = process.platform === "darwin" ? 4 : 2;
const [port, dir, ...extra] = process.argv.slice(2);
if (!port || !dir || !isAbsolute(dir) || extra.length) {
  console.error("usage: node cut-tab-row.mjs <port> <absolute dir>");
  process.exit(2);
}

const from = join(dir, NAME);
const to = join(dir, INTO, NAME);
const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return null; } };
const app = connect(port);
const verdict = verdicts();

// A real press on the row (it focuses the tree frame and the row), then Ctrl/Cmd+<letter> to that frame.
async function rowKey(page, tree, name, letter) {
  await markOwner(page, tree, "cut-tab-tree");
  const [offset, point] = await Promise.all([
    evaluate(page, `(() => { const r = ${ownerIframe("cut-tab-tree")}.getBoundingClientRect(); return { x: r.x, y: r.y }; })()`),
    evaluate(tree, `(() => {
      const node = [...document.querySelectorAll("[role=tree] *")].filter((n) => n.textContent.trim() === ${JSON.stringify(name)}).pop();
      const r = node?.getBoundingClientRect();
      return r ? { x: r.x + 10, y: r.y + r.height / 2 } : null;
    })()`),
  ]);
  if (!point) return false;
  await press(page, offset.x + point.x, offset.y + point.y);
  await sleep(300);
  const key = { key: letter, code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), modifiers: COMMAND };
  await call(page, "Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
  await call(page, "Input.dispatchKeyEvent", { type: "keyUp", ...key });
  return true;
}

writeFileSync(from, "cut\n");
mkdirSync(join(dir, INTO), { recursive: true });
try {
  const page = await app.appPage();
  await showThisComputer(page);
  const tree = await until(async () => {
    for (const frame of await app.filesFrames()) {
      const text = await evaluate(frame, "document.body.innerText").catch(() => "");
      if (text.includes(NAME) && text.includes(INTO)) return frame;
    }
    return null;
  });
  const pane = tree ? await openFile(tree, NAME, app) : null;
  const typed = await armAndType(page, pane, "a");
  const saved = typed && await waitFor(async () => read(from)?.includes("a"), Boolean, 5000);
  verdict.say("239 tab-saves-before", Boolean(saved), `bytes ${JSON.stringify(read(from))}`);
  // Typed, then cut at once: the move must not lose a letter the autosave has not written yet.
  await armAndType(page, pane, "b");
  const cut = await rowKey(page, tree, NAME, "x");
  const pasted = cut && await rowKey(page, tree, INTO, "v");
  const moved = pasted && await waitFor(async () => existsSync(to) && !existsSync(from), Boolean, 6000);
  verdict.say("239 cut-paste-moves", Boolean(moved), `cut ${cut}, paste ${pasted}, old ${existsSync(from)}, new ${existsSync(to)}`);
  // Each armAndType presses at the start of the first line, so letters land in front: "b" then "a".
  const kept = moved && await waitFor(async () => read(to)?.startsWith("bacut"), Boolean, 6000);
  const gone = pane ? await evaluate(pane, `document.body.innerText.includes(${JSON.stringify(GONE)})`).catch(() => null) : null;
  verdict.say("239 tab-follows-keeps-edits", Boolean(kept) && gone === false, `new bytes ${JSON.stringify(read(to))}, gone line ${gone}`);
  await armAndType(page, pane, "c");
  const next = await waitFor(async () => read(to)?.startsWith("cbacut"), Boolean, 6000);
  verdict.say("239 next-save-at-new-path", Boolean(next) && !existsSync(from), `new bytes ${JSON.stringify(read(to))}, old path back ${existsSync(from)}`);
} finally {
  rmSync(from, { force: true });
  rmSync(join(dir, INTO), { recursive: true, force: true });
}
verdict.end();
