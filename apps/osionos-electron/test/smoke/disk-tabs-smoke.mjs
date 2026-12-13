// The packaged smoke for "This computer" files as body tabs (groot ADR 0099, LF38 a, b, e): run
// against a started ASAP Local whose data folder already grants one folder holding FILE.
//   node disk-tabs-smoke.mjs <debug port> <file name in the granted folder's top level>
// It drives the real window over the DevTools protocol. It grants nothing and answers no dialog.
// Caveat: it reads the window as it finds it. A person clicking in the same window while it runs
// makes its counts wrong in either direction; run it on a copy nobody is using.
import { FILES_PAGE, clickRow, connect, evaluate, showThisComputer, until, verdicts } from "./disk-cdp.mjs";

const [port, fileName] = process.argv.slice(2);
if (!port || !fileName) { console.error("usage: disk-tabs-smoke.mjs <port> <file>"); process.exit(2); }

const app = connect(port);
const verdict = verdicts();
const textOf = (target) => evaluate(target, "document.body.innerText");
const hasEditor = (target) => evaluate(target, "Boolean(document.querySelector('.monaco-editor'))");

const page = await app.appPage();
if (!page) { console.error("no app://osionos page on this port"); process.exit(2); }
await showThisComputer(page);

// The tree's frame is the files frame that lists the file; a pane's frame shows the editor instead.
const tree = await until(async () => {
  for (const frame of await app.filesFrames()) if ((await textOf(frame)).includes(fileName) && !(await hasEditor(frame))) return frame;
  return null;
});
verdict.say("the Explorer frames the folder tree", Boolean(tree), tree ? "" : `no app://files frame lists ${fileName}`);
if (!tree) verdict.end();

const before = (await app.filesFrames()).length;
verdict.say("the file's row is in the tree", (await clickRow(tree, fileName)) === true);

const after = await until(async () => (await app.filesFrames()).length, (count) => count > before);
verdict.say("LF38 b: a click opens another frame at exactly the files page", after === before + 1, `${before} -> ${after} frames`);
verdict.say("the tree's frame still shows the folders", (await textOf(tree)).includes(fileName) && !(await hasEditor(tree)));

const pane = await until(async () => {
  for (const frame of await app.filesFrames()) if (frame.id !== tree.id && await hasEditor(frame)) return frame;
  return null;
});
verdict.say("the new frame shows the file in an editor", Boolean(pane));

const tab = await until(() => evaluate(page, `[...document.querySelectorAll("[role=tab]")].some((node) => node.textContent.includes(${JSON.stringify(fileName)}))`));
verdict.say("the body has a tab named after the file", tab === true);

const inBody = await evaluate(page, `(() => {
  const frames = [...document.querySelectorAll("iframe")].filter((frame) => frame.src === ${JSON.stringify(FILES_PAGE)});
  const widest = frames.map((frame) => frame.getBoundingClientRect()).sort((a, b) => b.width - a.width)[0];
  return { frames: frames.length, queries: frames.filter((frame) => frame.src.includes("?")).length, widest: widest ? Math.round(widest.width) : 0, window: innerWidth };
})()`);
verdict.say("the file's frame is the wide one, with no query on any frame", inBody.frames >= 2 && inBody.queries === 0 && inBody.widest > inBody.window / 3, JSON.stringify(inBody));

// LF38 a: the app's page reaches no frame's document and no fs answer (LF1, LF2), with several frames up.
const reach = await evaluate(page, `(async () => {
  const frames = [...document.querySelectorAll("iframe")].filter((frame) => frame.src === ${JSON.stringify(FILES_PAGE)});
  const documents = frames.map((frame) => { try { return frame.contentWindow.document ? "open" : "none"; } catch { return "blocked"; } });
  const fetched = await fetch("app://files/api/fs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "hello" }) })
    .then((response) => "status " + response.status, () => "refused");
  const simple = await fetch("app://files/api/fs", { method: "POST", mode: "no-cors", body: JSON.stringify({ op: "hello" }) })
    .then((response) => (response.type === "opaque" ? "opaque" : "status " + response.status), () => "refused");
  return { documents, fetched, simple };
})()`);
verdict.say("LF38 a: every files frame's document is closed to the app's page", reach.documents.length >= 2 && reach.documents.every((state) => state === "blocked"), reach.documents.join(","));
verdict.say("LF38 a: the app's page gets no answer from app://files/api/fs", reach.fetched === "refused" || /^status 4/.test(reach.fetched), `${reach.fetched}, no-cors ${reach.simple}`);

// LF38 e: past 16 live frames, the next one says so instead of staying blank.
const crowd = await evaluate(page, `(() => {
  const have = [...document.querySelectorAll("iframe")].filter((frame) => frame.src === ${JSON.stringify(FILES_PAGE)}).length;
  const host = document.createElement("div");
  host.id = "disk-tabs-smoke";
  host.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;overflow:hidden";
  for (let made = have; made < 17; made += 1) {
    const frame = document.createElement("iframe");
    frame.src = ${JSON.stringify(FILES_PAGE)};
    frame.style.cssText = "width:400px;height:300px";
    host.append(frame);
  }
  document.body.append(host);
  return 17 - have;
})()`);
const crowded = await until(async () => {
  let told = 0;
  for (const frame of await app.filesFrames()) if ((await textOf(frame).catch(() => "")).includes("Too many files from this computer are open")) told += 1;
  return told;
}, (told) => told >= 1);
verdict.say("LF38 e: the 17th frame says too many files are open", crowded === 1, `${crowd} frames added, ${crowded} refused`);
await evaluate(page, `document.getElementById("disk-tabs-smoke")?.remove()`);
verdict.end();
