// The DevTools-protocol calls the "This computer" smokes share: list a started app's targets by
// port (they run against a copy somebody started, not one they launch, unlike smoke-cdp.mjs),
// evaluate in one, send it real input. A files frame is its own process, so it is its own target.
// Caveat: until() polls every WAIT_MS for 10 s at most; a machine slower than that reads as a
// failed verdict, never as a passed one.
export const FILES_PAGE = "app://files/index.html";
const WAIT_MS = 250;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The page's <iframe> that hosts one files frame target. With two panes up, "the first visible files
// iframe" can be the other pane, so a row would press or attack the wrong file. main's DevTools knows
// the owner of a frame target (its target id is its frame id); the page then finds it by a mark.
export const ownerIframe = (tag) => `document.querySelector(${JSON.stringify(`iframe[data-smoke-pane="${tag}"]`)})`;
export async function markOwnerWith(send, frameId, tag) {
  const { backendNodeId } = await send("DOM.getFrameOwner", { frameId });
  const { object } = await send("DOM.resolveNode", { backendNodeId });
  await send("Runtime.callFunctionOn", {
    objectId: object.objectId, arguments: [{ value: tag }],
    functionDeclaration: "function (tag) { for (const f of document.querySelectorAll('iframe')) if (f.dataset.smokePane === tag) delete f.dataset.smokePane; this.dataset.smokePane = tag; }",
  });
}
export const markOwner = (page, frame, tag) => withSocket(page, (send) => markOwnerWith(send, frame.id, tag));

export function connect(port) {
  const targets = async () => (await fetch(`http://127.0.0.1:${port}/json`)).json();
  return {
    targets,
    filesFrames: async () => (await targets()).filter((target) => target.url === FILES_PAGE),
    appPage: async () => (await targets()).find((target) => target.type === "page" && target.url.startsWith("app://osionos/")),
  };
}

// One socket per use: nothing stays attached to the app between calls.
async function withSocket(target, use) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let next = 0;
  const pending = new Map();
  socket.addEventListener("message", (message) => {
    const answer = JSON.parse(message.data);
    const waiting = pending.get(answer.id);
    if (!waiting) return;
    pending.delete(answer.id);
    if (answer.error) waiting.reject(new Error(`${waiting.method}: ${answer.error.message}`));
    else waiting.resolve(answer.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++next, { resolve, reject, method });
    socket.send(JSON.stringify({ id: next, method, params }));
  });
  try { return await use(send); } finally { socket.close(); }
}

export const call = (target, method, params = {}) => withSocket(target, (send) => send(method, params));

export async function evaluate(target, expression) {
  const result = await call(target, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "evaluate failed");
  return result.result?.value;
}

export async function until(read, accept = Boolean) {
  let last;
  for (let waited = 0; waited <= 10_000; waited += WAIT_MS) {
    last = await read().catch(() => undefined);
    if (accept(last)) return last;
    await sleep(WAIT_MS);
  }
  return last;
}

// A press the page sees as the person's own (isTrusted), at window coordinates.
export async function press(page, x, y) {
  const at = { x, y, button: "left", clickCount: 1 };
  await call(page, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await call(page, "Input.dispatchMouseEvent", { type: "mousePressed", ...at });
  await call(page, "Input.dispatchMouseEvent", { type: "mouseReleased", ...at });
}

// Typed into whatever holds the keyboard's focus in that target.
export const type = (target, text) => call(target, "Input.insertText", { text });

export function verdicts() {
  const seen = [];
  return {
    say(name, pass, detail = "") { seen.push(pass); console.log(`${pass ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); },
    skip(name, why) { seen.push(false); console.log(`SKIP ${name} — ${why}`); },
    end() {
      const failed = seen.filter((pass) => !pass).length;
      console.log(`${seen.length - failed}/${seen.length} verdicts pass`);
      process.exit(failed ? 1 : 0);
    },
  };
}

// The Explorer's section starts collapsed, and the tree draws no row it has no room for.
export const showThisComputer = (page) => evaluate(page, `(() => {
  const section = document.querySelector('section[aria-label="This computer"]');
  const frame = section?.querySelector("iframe");
  if (!section || !frame || frame.getBoundingClientRect().height > 0) return;
  [...section.querySelectorAll("button")].find((node) => node.textContent.trim() === "This computer")?.click();
})()`);

// The innermost element holding the name: its click bubbles to the row, a click on the treeitem does not reach it.
export const clickRow = (tree, name) => evaluate(tree, `(() => {
  const row = [...document.querySelectorAll("[role=tree] *")].filter((node) => node.textContent.trim() === ${JSON.stringify(name)}).pop();
  row?.click();
  return Boolean(row);
})()`);
