// R265 row (asap #265): a file whose folder other accounts can write shows the quiet line in its tab;
// Make private… in main's box narrows that folder and the line goes. Run beside a started ASAP Local
// whose root `dir` is granted with edits on:
//   node chain-row.mjs <port> <absolute dir> --box-yes "<shell command that presses Make private>"
// The row makes `dir` 777 for the run and puts its mode back after.
// Caveat: the box is answered by the given command; one that misses the box reads as "line stayed".
import { execSync } from "node:child_process";
import { chmodSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { connect, evaluate, showThisComputer, until, verdicts } from "./disk-cdp.mjs";
import { armAndType, openFile, waitFor } from "./disk-perms-smoke.mjs";

const LINE = "Other accounts on this computer can change a folder on the way to this file.";
const [port, dir, flag, yes, ...extra] = process.argv.slice(2);
if (!port || !dir || !isAbsolute(dir) || flag !== "--box-yes" || !yes || extra.length) {
  console.error('usage: node chain-row.mjs <port> <absolute dir> --box-yes "<command>"');
  process.exit(2);
}

// Only `dir` may be on main's list: a shared folder above it would be narrowed too, outside the fixture.
// Approximates rule A on Linux with "our own group" (the app's proof may still refuse it and list it).
for (let at = dirname(dir); ; at = dirname(at)) {
  const { mode, gid } = lstatSync(at);
  const others = (mode & 0o002) !== 0 && (mode & 0o1000) === 0;
  const group = (mode & 0o020) !== 0 && (process.platform !== "linux" || gid !== process.getgid());
  if (others || group) {
    console.error(`chain-row: ${at} is shared, so main's box would list it too`);
    process.exit(2);
  }
  if (at === "/") break;
}

const NAME = "chain-row.txt";
const file = join(dir, NAME);
const modeOf = () => lstatSync(dir).mode & 0o7777;
const kept = modeOf();
const shown = `document.body.innerText.includes(${JSON.stringify(LINE)})`;
const BUTTON = `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Make private…")`;
const app = connect(port);
const verdict = verdicts();
writeFileSync(file, "chain\n");
chmodSync(dir, 0o777);
try {
  const page = await app.appPage();
  await showThisComputer(page);
  const tree = await until(async () => {
    for (const frame of await app.filesFrames()) {
      if ((await evaluate(frame, "document.body.innerText").catch(() => "")).includes(NAME)) return frame;
    }
    return null;
  });
  const pane = tree ? await openFile(tree, NAME, app) : null;
  const seen = Boolean(pane && await until(() => evaluate(pane, `${shown} && Boolean(${BUTTON})`)));
  verdict.say("R265 line-shown", seen, pane ? `mode ${modeOf().toString(8)}` : "no tab");
  if (seen) {
    await evaluate(pane, `${BUTTON}.click()`);
    let answered = true;
    try { execSync(yes, { stdio: "ignore" }); } catch { answered = false; }
    const narrowed = await waitFor(async () => modeOf() === 0o755, Boolean, 6000);
    const gone = narrowed && await waitFor(() => evaluate(pane, `!(${shown})`), Boolean, 6000);
    verdict.say("R265 make-private-clears", Boolean(answered && narrowed && gone),
      `box ${answered ? "answered" : "not answered"}, mode ${modeOf().toString(8)}, line ${gone ? "gone" : "still shown"}`);
    // R265 item 1: a shared folder never refused a save, and a private one still takes it.
    const typed = await armAndType(page, pane, "p");
    const saved = typed && await waitFor(async () => readFileSync(file, "utf8").includes("p"), Boolean, 5000);
    verdict.say("R265 save-still-works", Boolean(saved), `bytes ${JSON.stringify(readFileSync(file, "utf8"))}`);
  }
} finally {
  chmodSync(dir, kept);
  rmSync(file, { force: true });
}
verdict.end();
