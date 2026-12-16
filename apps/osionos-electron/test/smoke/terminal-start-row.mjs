// asap #240 row (ruling R240): a terminal opened from the app's Terminal menu, with no Explorer item
// behind it, starts in the first This-computer folder of the Explorer. Run beside a started ASAP Local
// whose first granted folder is `dir` (its realpath), on Linux or macOS:
//   SMOKE_CDP_PORT=<port> node terminal-start-row.mjs <absolute dir>
// Caveat: the folder is read from the xterm rows the page draws; a shell slower than 10 s to answer, or a
// path wrapped across rows by a narrow panel, reads FAIL, never a pass.
import { isAbsolute } from "node:path";
import { cdp, pageTarget } from "./smoke-cdp.mjs";
import { openFromMenu, terminalTarget, typeLine } from "./terminal-view-check.mjs";

const [dir, ...extra] = process.argv.slice(2);
if (!dir || !isAbsolute(dir) || extra.length || process.platform === "win32") {
  console.error("usage (Linux, macOS): SMOKE_CDP_PORT=<port> node terminal-start-row.mjs <absolute dir>");
  process.exit(2);
}

const app = cdp((await pageTarget()).webSocketDebuggerUrl);
await app.ready;
const whyNot = await openFromMenu(app);
const target = whyNot ? null : await terminalTarget();
let line = null;
if (target) {
  const term = cdp(target.webSocketDebuggerUrl);
  await term.ready;
  await term.send("Runtime.enable");
  // The typed line holds "cwd=$(", never "cwd=/": only the shell's answer starts with the folder.
  const rows = await typeLine(term, 'echo "cwd=$(pwd -P)"', (out) => /^cwd=\//m.test(out));
  line = rows.split("\n").map((row) => row.trim()).find((row) => row.startsWith("cwd=/")) ?? null;
  term.close();
}
app.close();
const want = `cwd=${dir}`;
const pass = line === want;
console.log(`${pass ? "PASS" : "FAIL"} 240 new-terminal-starts-in-first-folder — ${target ? `shell says ${JSON.stringify(line)}, want ${JSON.stringify(want)}` : whyNot || "no terminal view"}`);
process.exit(pass ? 0 : 1);
