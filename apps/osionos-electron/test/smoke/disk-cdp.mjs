// The DevTools-protocol calls the "This computer" smokes share: list a started app's targets by
// port (they run against a copy somebody started, not one they launch, unlike smoke-cdp.mjs),
// evaluate in one, send it real input. A files frame is its own process, so it is its own target.
// Caveat: until() polls every WAIT_MS for 10 s at most; a machine slower than that reads as a
// failed verdict, never as a passed one.
export const FILES_PAGE = "app://files/index.html";
const WAIT_MS = 250;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function connect(port) {
  const targets = async () => (await fetch(`http://127.0.0.1:${port}/json`)).json();
  return {
    targets,
    filesFrames: async () => (await targets()).filter((target) => target.url === FILES_PAGE),
    appPage: async () => (await targets()).find((target) => target.type === "page" && target.url.startsWith("app://osionos/")),
  };
}

// One protocol call on its own socket: nothing stays attached to the app between calls.
export async function call(target, method, params = {}) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  try {
    return await new Promise((resolve, reject) => {
      socket.addEventListener("message", (message) => {
        const answer = JSON.parse(message.data);
        if (answer.id !== 1) return;
        if (answer.error) reject(new Error(`${method}: ${answer.error.message}`));
        else resolve(answer.result);
      });
      socket.send(JSON.stringify({ id: 1, method, params }));
    });
  } finally {
    socket.close();
  }
}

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
