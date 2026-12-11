// The terminal window, as the desktop smokes check it (groot F14 T1-T5, ADR 0096 TO8): something
// opened it, its shell answers a typed command, and its page cannot fetch the app's origin.
// Caveat: the command is typed with CDP Input.insertText into the focused terminal, then one CDP
// Enter key. That proves the page-to-shell path, not a physical keyboard.
import { cdp, pick, sleep } from "./smoke-cdp.mjs";

// WHY two spellings: cmd.exe's echo does no arithmetic. Neither typed line contains "smoke-42",
// so only the shell's answer can match.
const COMMAND = process.platform === "win32" ? "echo smoke-%CD:~0,0%42" : "echo smoke-$((6*7))";

async function terminalTarget() {
  for (let i = 0; i < 40; i++, await sleep(500)) {
    const found = (await (await fetch("http://127.0.0.1:9222/json")).json()).find((x) => x.type === "page" && x.url.startsWith("app://terminal/"));
    if (found) return found;
  }
  return null;
}

/** Records the verdicts on a terminal window that `opener` just asked for; returns what its page logged. */
export async function checkTerminalWindow(verdict, opener, whyNot = "") {
  const target = await terminalTarget();
  verdict(Boolean(target), `${opener}-opens-terminal`, target ? target.url : `no app://terminal window in 20 s${whyNot}`);
  if (!target) return [];
  const t = cdp(target.webSocketDebuggerUrl);
  await t.ready;
  await t.send("Runtime.enable"); await t.send("Log.enable"); await t.send("Network.enable");
  const inTerm = async (expression) => (await t.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression })).result?.result?.value;
  const rows = () => inTerm(`[...document.querySelectorAll(".xterm-rows")].map((r) => r.innerText).join("\\n")`);
  for (let i = 0; i < 30 && !(await inTerm(`Boolean(document.querySelector(".xterm-helper-textarea"))`)); i++) await sleep(500);
  await inTerm(`document.querySelector(".xterm-helper-textarea")?.focus()`);
  // WHY this long: a terminal the app's page asked for drops every key for one second after it
  // takes focus (ADR 0096 TO4), and the Enter below is a key.
  await sleep(1500);
  await t.send("Input.insertText", { text: COMMAND });
  for (const type of ["keyDown", "keyUp"]) await t.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : undefined });
  let out = "";
  for (let i = 0; i < 20 && !out.includes("smoke-42"); i++, await sleep(500)) out = String(await rows());
  verdict(out.includes("smoke-42"), "terminal-shell-answers", out.includes("smoke-42") ? "smoke-42 echoed" : `rows: ${out.slice(-200)}`);
  const fetched = await inTerm(`fetch("app://osionos/api/workspaces").then(() => "fetched", (e) => "refused")`);
  verdict(fetched === "refused", "terminal-cannot-fetch", String(fetched));
  const logged = t.events.map(pick).filter(Boolean);
  t.close();
  return logged;
}
