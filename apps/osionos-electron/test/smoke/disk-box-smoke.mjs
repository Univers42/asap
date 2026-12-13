// The packaged smoke for main's "Allow edits" box and the save behind it (groot ADR 0099, LF38 c:
// LF32, LF34, LF35). Run ON the machine showing the app, with the test copy's window in front and
// a file from a read-only granted folder open in a tab:
//   node disk-box-smoke.mjs <debug port> <absolute path of that file> <the copy's main pid>
// It presses and types in the real window, answers main's box through the accessibility
// interface, and reads the file from disk itself. Never point it at a folder that matters: it
// rewrites the file.
// Caveat: every wait is a fixed pause sized to the editor's 1.2 s autosave; a slower machine
// fails a "the save landed" verdict. The box's default is measured by Escape only (Return
// answers nothing on macOS when the default and cancel button are the same one).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { connect, evaluate, press, type, sleep, FILES_PAGE } from "./disk-cdp.mjs";
const [port, filePath, pid] = process.argv.slice(2);
const app = connect(port);
const page = await app.appPage();
let pane = null;
for (const f of await app.filesFrames()) if (await evaluate(f, "Boolean(document.querySelector('.monaco-editor')) && innerWidth > 0")) pane = f;
const say = (name, ok, note = "") => console.log(`${ok ? "PASS" : "FAIL"} ${name}${note ? " — " + note : ""}`);
const disk = () => readFileSync(filePath, "utf8");
const buffer = () => evaluate(pane, "document.querySelector('.view-lines')?.innerText ?? ''");
const text = () => evaluate(pane, "document.body.innerText");
const click = (label) => evaluate(pane, `(() => { const b = [...document.querySelectorAll("button")].find((n) => n.textContent.trim().startsWith(${JSON.stringify(label)})); b?.click(); return Boolean(b); })()`);
const box = (script) => execFileSync("osascript", ["-e", `tell application "System Events" to tell (first process whose unix id is ${Number(pid)})\n${script}\nend tell`], { encoding: "utf8", timeout: 15000 }).trim();
const sheets = () => Number(box("return count of sheets of window 1"));
const pressPane = async () => {
  const at = JSON.parse(await evaluate(page, `JSON.stringify((() => { const f = [...document.querySelectorAll("iframe")].filter((x) => x.src === ${JSON.stringify(FILES_PAGE)} && !x.closest("[inert]") && !x.closest("aside"))[0]; const r = f.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 4), y: Math.round(r.top + r.height / 2) }; })())`));
  await press(page, at.x, at.y);
  await sleep(600);
};
if ((await text()).includes("Take the disk")) { await click("Take the disk"); await sleep(1000); }
const before = disk();
await pressPane();
await type(pane, "B2");
await sleep(3000);
say("after a real press the editor takes typing", (await buffer()).includes("B2"));
say("LF34: a read-only folder takes no save, and the pane offers Allow edits", disk() === before && (await text()).includes("Allow edits"));
await click("Allow edits");
await sleep(1500);
say("LF32: main's own box is up", sheets() === 1, box('return value of static text 1 of sheet 1 of window 1'));
execFileSync("osascript", ["-e", 'tell application "System Events" to key code 53']);
await sleep(1500);
say("LF32: Escape answers Keep read-only: no box left, disk unchanged", sheets() === 0 && disk() === before);
await click("Allow edits");
await sleep(1500);
box('click button "Allow edits" of sheet 1 of window 1');
await sleep(3500);
say("LF34: after Allow edits the waiting change is saved", disk().includes("B2"), JSON.stringify(disk().slice(0, 60)));
// LF35: the disk changes under an unsaved buffer; the next save must not overwrite it.
await pressPane();
await type(pane, "C3");
writeFileSync(filePath, disk() + "// outside\n");
await sleep(4000);
say("LF35: a save over an outside change is refused and says so", disk().includes("// outside") && !disk().includes("C3") && (await text()).includes("Take the disk"), JSON.stringify(disk().slice(0, 80)));
await click("Take the disk");
await sleep(1200);
// Monaco draws a space as a no-break space.
say("LF35: Take the disk shows the outside text", (await buffer()).replaceAll("\u00a0", " ").includes("// outside"));
process.exit(0);
