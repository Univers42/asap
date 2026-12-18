// Tiny X11 test client for PP7 and PP10: maps a normal window, optionally ignores
// WM_DELETE_WINDOW, and prints the running count of KeyPress events to stdout. With
// --map-on-signal it prints "armed" and maps its window only on SIGUSR2 (T-LP2a: an already
// running program that a later launch asks for a new window, the way kate does). SIGUSR1 starts
// Node's inspector, so it is not used.
import { hostname } from "node:os";
import { connectX11 } from "../../native/x11Wire.mjs";

const XA_CARDINAL = 6;
const XA_ATOM = 4;
const XA_STRING = 31;
const WM_CLIENT_MACHINE = 36;
const WM_CLASS = 67;
const KEY_PRESS_MASK = 0x1;
const KEY_PRESS_EVENT = 2;

function parseArgs(argv) {
  const opts = { ignoreDelete: false, mapOnSignal: false, x: 120, y: 120, w: 360, h: 240, cls: "keylog" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--ignore-delete") opts.ignoreDelete = true;
    else if (a === "--map-on-signal") opts.mapOnSignal = true;
    else if (a === "--x") opts.x = Number(argv[++i]);
    else if (a === "--y") opts.y = Number(argv[++i]);
    else if (a === "--w") opts.w = Number(argv[++i]);
    else if (a === "--h") opts.h = Number(argv[++i]);
    else if (a === "--class") opts.cls = argv[++i];
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mapOnSignal) {
    // A signal listener alone does not keep Node running; the timer does until the signal comes.
    const alive = setInterval(() => undefined, 60_000);
    const asked = new Promise((resolve) => process.once("SIGUSR2", resolve));
    process.stdout.write("armed\n");
    await asked;
    clearInterval(alive);
  }
  const x11 = await connectX11();
  const [pidAtom, typeAtom, normalAtom, protoAtom, delAtom] = await Promise.all([
    x11.internAtom("_NET_WM_PID"),
    x11.internAtom("_NET_WM_WINDOW_TYPE"),
    x11.internAtom("_NET_WM_WINDOW_TYPE_NORMAL"),
    x11.internAtom("WM_PROTOCOLS"),
    x11.internAtom("WM_DELETE_WINDOW"),
  ]);
  const win = await x11.createWindow({ parent: x11.root, x: opts.x, y: opts.y, width: opts.w, height: opts.h });
  const wmClass = Buffer.from(`${opts.cls}\0${opts.cls}\0`, "latin1");
  await x11.changeProperty(win, WM_CLASS, XA_STRING, wmClass);
  await x11.changeProperty(win, WM_CLIENT_MACHINE, XA_STRING, Buffer.from(hostname(), "latin1"));
  await x11.changeProperty(win, pidAtom, XA_CARDINAL, [process.pid]);
  await x11.changeProperty(win, typeAtom, XA_ATOM, [normalAtom]);
  await x11.changeProperty(win, protoAtom, XA_ATOM, [delAtom]);
  // PP7: select KeyPress (0x1) via changeWindowAttributes without modifying x11Wire.mjs.
  await x11.changeWindowAttributes(win, { eventMask: KEY_PRESS_MASK });
  await x11.mapWindow(win);

  let count = 0;
  x11.onEvent((e) => {
    if (e.type === "other" && e.code === KEY_PRESS_EVENT) {
      count += 1;
      process.stdout.write(`${count}\n`);
    } else if (!opts.ignoreDelete && e.type === "client" && e.atom === protoAtom && e.data[0] === delAtom) {
      // PP10: close cleanly when WM_DELETE_WINDOW is not ignored.
      void x11.destroyWindow(win).finally(() => { x11.close(); process.exit(0); });
    } else if (e.type === "closed") {
      process.exit(0);
    }
  });
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err.message}\n`);
  process.exit(1);
});
