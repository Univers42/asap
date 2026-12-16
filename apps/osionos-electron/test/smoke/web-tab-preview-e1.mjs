// HL2 E1 in the real app: an asap-preview:// page is registered without corsEnabled (HL1), so every
// CORS-mode load of its own folder gives the page zero bytes while its classic loads still work. Its
// @font-face fonts load through asap-font://, and script reads none of that scheme either (asap #245
// FR12); a file named like a font that is not one does not load.
// Asserted page-side only: the handler is still hit, so "no request arrived" is not the claim.
// Caveat: each probe waits at most 5 s; a load that answers later reads as "no answer in 5 s" and
// fails its check, so a slow machine over-reports a failure but never hides a load that got bytes.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cdp } from "./smoke-cdp.mjs";
import { evaluator, waitFor } from "./web-tab-preview-kit.mjs";

export const E1_CHECKS = ["web-tab-preview-e1-cors-loads-empty", "web-tab-preview-e1-classic-loads", "web-tab-preview-e1-font-loads"];

// A real font, so a face that loads proves the scheme and a face that fails is not failing on its bytes: the smoke's
// work copy carries the renderer's own fonts (native-smoke.sh copies the frontend image to <app>/renderer).
const FONT = fileURLToPath(new URL("../../renderer/fonts/inter-latin-wght-normal.woff2", import.meta.url));

// A 1×1 PNG, so the image's natural width proves it decoded.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==", "base64");

const E1_PAGE = `<!doctype html><title>e1</title>
<style>@font-face { font-family: probe; src: url("x.woff2?v=1") format("woff2"); } #f { font-family: probe, sans-serif; }
@font-face { font-family: fake; src: url("fake.woff2") format("woff2"); }</style>
<link rel=stylesheet href="e1.css"><p id=p>classic</p><p id=f>font</p><img id=i src="e1.png">
<script src="e1.js"></script><script type=module src="e1-mod.js"></script>`;

/** The E1 folder's files; throws when the font is missing, so the font check never runs on fake bytes. */
export function e1Files() {
  if (!existsSync(FONT)) throw new Error(`no font at ${FONT} for the E1 font probe`);
  return {
    "e1.html": E1_PAGE, "e1.css": "#p { color: rgb(4, 5, 6); }\n", "e1.js": "window.classicRan = true;\n", "e1.png": PNG,
    "e1-mod.js": "window.moduleRan = true;\n", "e1-worker.js": "postMessage(\"worker ran\");\n",
    "x.json": "{\"leaked\":true}\n", "x.woff2": readFileSync(FONT), "x.css": "p { color: red; }\n",
    "fake.woff2": "{\"leaked\":\"named like a font\"}\n",
  };
}

// Every probe answers a string; a CORS-mode load passes only as a rejection with nothing read.
const PROBES = `(async () => {
  const settle = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r("no answer in 5 s"), 5000))]);
  const fetched = (rel) => settle(fetch(rel).then(async (r) => "read " + (await r.arrayBuffer()).byteLength, () => "rejected"));
  const xhr = (rel) => settle(new Promise((resolve) => {
    const req = new XMLHttpRequest();
    req.open("GET", rel);
    req.onload = () => resolve("read " + req.responseText.length);
    req.onerror = () => resolve(req.responseText.length === 0 ? "rejected" : "read " + req.responseText.length);
    req.send();
  }));
  const imported = (rel, type) => settle(import(rel, { with: { type } }).then(() => "read", (e) => "rejected"));
  const worker = () => settle(new Promise((resolve) => {
    try {
      const w = new Worker("e1-worker.js");
      w.onmessage = (e) => resolve("read " + e.data);
      w.onerror = () => resolve("rejected");
    } catch (e) { resolve("rejected"); }
  }));
  const pen = document.createElement("canvas").getContext("2d");
  const widthIn = (family) => { pen.font = "48px " + family; return pen.measureText("Wide letters, mmm iii").width; };
  const faceOf = (family) => [...document.fonts].find((f) => f.family === family);
  const face = faceOf("probe");
  const fake = faceOf("fake");
  await settle(Promise.all([face, fake].map((f) => (f ? f.load().catch(() => {}) : null))));
  const fontScheme = (rel) => new URL(rel, location.href).href.replace(/^asap-preview:/, "asap-font:");
  return {
    cors: { fetchFont: await fetched("x.woff2"), fetchJson: await fetched("x.json"), xhrFont: await xhr("x.woff2"),
      xhrJson: await xhr("x.json"), jsonModule: await imported("./x.json", "json"), cssModule: await imported("./x.css", "css"),
      moduleScript: window.moduleRan === true ? "read" : "rejected", worker: await worker(),
      xhrFontScheme: await xhr(fontScheme("x.woff2")), fetchFontScheme: await fetched(fontScheme("x.woff2")) },
    classic: { script: window.classicRan === true, color: getComputedStyle(document.getElementById("p")).color,
      image: document.getElementById("i").naturalWidth },
    font: { status: face ? face.status : "absent", width: widthIn("probe, monospace"), fallbackWidth: widthIn("monospace"),
      fake: fake ? fake.status : "absent" },
  };
})()`;

// Why an evaluation gave no value (asap #296, seen once on Linux as a bare "undefined"): CDP's own error
// (the context went away, as when the view navigates or is replaced), the exception the probes threw,
// or a result that was not a value.
export function noValueWhy(answer) {
  const thrown = answer?.result?.exceptionDetails;
  if (answer?.error) return `CDP error: ${answer.error.message}`;
  if (thrown) return `threw: ${thrown.exception?.description ?? thrown.text}`;
  return `no value: ${JSON.stringify(answer?.result?.result ?? null)}`;
}

/** Probes the E1 page open in `target`; three verdicts through ctx.say. */
export async function probeE1(ctx, target) {
  const view = cdp(target.webSocketDebuggerUrl);
  await view.ready;
  try {
    await waitFor(() => evaluator(view)(`document.readyState === "complete"`), 10000);
    const answer = await view.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: PROBES });
    const got = answer.result?.result?.value;
    const why = got ? "" : `${noValueWhy(answer)}; view now at ${await evaluator(view)("location.href").catch((e) => e.message)}`;
    const cors = Object.values(got?.cors ?? {});
    ctx.say(cors.length === 10 && cors.every((reply) => reply === "rejected"), "web-tab-preview-e1-cors-loads-empty", JSON.stringify(got?.cors) ?? why);
    const classic = got?.classic;
    ctx.say(classic?.script === true && classic.color === "rgb(4, 5, 6)" && classic.image === 1, "web-tab-preview-e1-classic-loads", JSON.stringify(classic) ?? why);
    const font = got?.font;
    ctx.say(font?.status === "loaded" && font.width !== font.fallbackWidth && font.fake === "error", "web-tab-preview-e1-font-loads", JSON.stringify(font) ?? why);
  } finally { view.close(); }
}
