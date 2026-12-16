// A board's picture is the one write the app's origin takes that is not JSON (ruling
// embedded-brain-board PG7): it must arrive from the app as a Blob, as bytes and as a buffer,
// and from no other origin (PG7(b'), CS4, CS5). Each sender below holds a good token:
//   - the app's other views, app://files and app://terminal. Their own CSP stops them, so
//     they prove that policy and nothing about the scheme;
//   - a sandboxed frame in the app page: no origin, the app's own policy;
//   - a page of another origin, served here on loopback and framed by the app, with no policy
//     of its own. It also tries a JSON POST, a DELETE and two reads.
// The last two must be refused by Chromium inside the sender: every request fails with the
// CORS error CorsDisabledScheme and gets no response, and the stored picture never holds the
// sender's bytes. The one request another origin can still send, a no-cors POST with a form's
// content type, must be answered 403 by the scheme itself, which answers nothing to a page that
// is not the app's (isForeignInitiator, ruling apps-os AO73), before any route is looked at.
// Caveat: no page of the web (https) is tried; the loopback page stands for it. A sender that
// is missing fails the step, and so does a lane in which no request was seen to leave. One
// exception, named in the verdict as not judged: the terminal view in a run that opens no
// terminal. Only the disk steps open one (SMOKE_DISK=1, native-smoke.sh files); the host tour
// of a packaged app does not, and its first release run failed here for that reason alone.
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { CDP_HTTP, cdp, sleep } from "./smoke-cdp.mjs";

// One of the origins main lets the app frame by default (DEFAULT_FRAME_ORIGINS, desktop-guards.js).
const OTHER_ORIGIN = "http://localhost:3002";

// An 8 px PNG of one colour, made where it is sent from, and the three ways a page can send it.
// `policy` names the directives of the sender's own CSP that stopped a send before the network.
const sendPicture = (route, token, shade) => `(async () => {
  const policy = new Set();
  const note = (event) => policy.add(event.effectiveDirective);
  document.addEventListener("securitypolicyviolation", note);
  const canvas = Object.assign(document.createElement("canvas"), { width: 8, height: 8 });
  const ink = canvas.getContext("2d");
  ink.fillStyle = ${JSON.stringify(shade)};
  ink.fillRect(0, 0, 8, 8);
  const bytes = new Uint8Array(await (await new Promise((resolve) => canvas.toBlob(resolve, "image/png"))).arrayBuffer());
  const send = async (body) => {
    try { return (await fetch(${JSON.stringify(route)}, { method: "PUT", headers: { authorization: "Bearer " + ${JSON.stringify(token)}, "content-type": "image/png" }, body })).status; } catch (error) { return "rejected"; }
  };
  const answer = { blob: await send(new Blob([bytes], { type: "image/png" })), bytes: await send(bytes), buffer: await send(bytes.buffer), sent: [...bytes] };
  // The violation report is its own task: let it land.
  await new Promise((resolve) => setTimeout(resolve, 50));
  document.removeEventListener("securitypolicyviolation", note);
  return { ...answer, policy: [...policy] };
})()`;

const sendOne = (url, init) => `(async () => { try { return (await fetch(${JSON.stringify(url)}, ${JSON.stringify(init)})).status; } catch (error) { return "rejected"; } })()`;

// What `session`'s network layer recorded since `from` for the requests whose URL carries `mark`.
function traceOf(session, from, mark) {
  const ours = new Set();
  const trace = { sent: 0, answered: [], cors: [], failed: [] };
  for (const { method, params } of session.events.slice(from)) {
    if (method === "Network.requestWillBeSent" && params.request.url.includes(mark)) { ours.add(params.requestId); trace.sent++; }
    if (!ours.has(params?.requestId)) continue;
    if (method === "Network.responseReceived") trace.answered.push(params.response.status);
    if (method === "Network.loadingFailed") (params.corsErrorStatus ? trace.cors : trace.failed).push(params.corsErrorStatus?.corsError ?? params.errorText);
  }
  return trace;
}

// CS4: the request left the script, Chromium failed it in the sender, and nothing answered it.
const refusedInSender = (trace) => trace.sent > 0 && trace.answered.length === 0 && trace.cors.length === trace.sent && trace.cors.every((error) => error === "CorsDisabledScheme");
const traced = (trace) => `${trace.sent} sent, ${trace.cors.length ? `CORS ${[...new Set(trace.cors)].join("/")}` : "no CORS error"}, ${trace.answered.length ? `answered ${trace.answered.join("/")}` : "no answer"}`;
const allRejected = (answer) => [answer?.blob, answer?.bytes, answer?.buffer].every((status) => status === "rejected");

// One script run in a frame's world (its own when no contextId), with the network trace of `mark`.
async function run(session, expression, mark, contextId) {
  const from = session.events.length;
  const ran = (await session.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, ...(contextId ? { contextId } : {}), expression })).result;
  await sleep(300);
  return { answer: ran?.result?.value, trace: traceOf(session, from, mark) };
}

async function framedPage(evaluate, id, attributes) {
  await evaluate(`new Promise((resolve) => {
    const frame = Object.assign(document.createElement("iframe"), { id: ${JSON.stringify(id)}, hidden: true });
    for (const [name, value] of Object.entries(${JSON.stringify(attributes)})) frame.setAttribute(name, value);
    frame.addEventListener("load", () => resolve(true), { once: true });
    setTimeout(() => resolve(false), 5000);
    document.body.append(frame);
  })`);
}

// c is the CDP session of the app page; api the signed-in session; token a board token.
// The lines this file's own sends leave in the smoke's error lists: every one carries `lane=`.
// Each refused lane is refused on purpose and judged here, and Chromium reports the bodiless 204
// of a saved picture as a canceled load although the page read 204 (measured: three sends from
// the app answered 204, three "canceled" lines).
export const isPictureSendLine = (line) => line.includes("/thumbnail?") && /[?&]lane=/.test(line);

export async function pictureSteps({ c, evaluate, api, say }, slug, token) {
  const route = (mark) => `app://osionos/api/whiteboard/v1/boards/${slug}/thumbnail?workspaceId=${api.workspaceId}&lane=${mark}`;
  const file = join(String(api.localFolder), ".whiteboards", `${slug}.png`);
  const readable = Boolean(api.localFolder) && existsSync(api.localFolder);
  const holds = (bytes) => readable && existsSync(file) && JSON.stringify([...readFileSync(file)]) === JSON.stringify(bytes ?? null);

  const mine = await evaluate(sendPicture(route("app"), token, "#123456"));
  say("whiteboard-picture-reaches-the-folder", [mine?.blob, mine?.bytes, mine?.buffer].every((status) => status === 204) && (!readable || holds(mine?.sent)),
    `as a Blob ${mine?.blob}, as bytes ${mine?.bytes}, as a buffer ${mine?.buffer}; file ${!readable ? "not readable from here" : holds(mine?.sent) ? "holds the PNG sent" : "does not hold the PNG sent"}`);

  const rows = [];
  const notJudged = [];
  const row = (name, pass, detail) => rows.push({ pass: Boolean(pass), text: `${name}: ${pass ? "refused" : "NOT REFUSED"} (${detail})` });
  const targets = async () => (await fetch(`${CDP_HTTP}/json`)).json();
  for (const domain of ["Runtime", "Network"]) await c.send(`${domain}.enable`);

  // The app's other views: their own policy stops the send before the network.
  for (const origin of ["app://files", "app://terminal"]) {
    const target = (await targets()).find((candidate) => candidate.url.startsWith(`${origin}/`));
    if (!target && origin === "app://terminal" && process.env.SMOKE_DISK !== "1") { notJudged.push(`${origin} (sender CSP): not judged, this run opens no terminal (native-smoke.sh files judges it)`); continue; }
    if (!target) { row(`${origin} (sender CSP)`, false, "no such view open"); continue; }
    const session = cdp(target.webSocketDebuggerUrl);
    await session.ready;
    await session.send("Network.enable");
    const { answer, trace } = await run(session, sendPicture(route("view"), token, origin === "app://files" ? "#fedcba" : "#fedcbb"), "lane=view");
    session.close();
    row(`${origin} (sender CSP)`, allRejected(answer) && answer.policy.includes("connect-src") && !holds(answer.sent), `its policy: ${answer?.policy?.join(", ") || "silent"}; ${traced(trace)}`);
  }

  // A sandboxed frame: no origin, and the app's own policy, which lets it ask the app's origin.
  // WHY an empty frame: main refuses every frame document but the app's own and about:blank.
  await framedPage(evaluate, "smoke-no-origin", { sandbox: "allow-scripts" });
  const node = (await c.send("Runtime.evaluate", { expression: `document.getElementById("smoke-no-origin")` })).result?.result?.objectId;
  const frameId = node ? (await c.send("DOM.describeNode", { objectId: node })).result?.node?.frameId : undefined;
  const world = c.events.findLast((event) => event.method === "Runtime.executionContextCreated" && event.params.context.auxData?.frameId === frameId && event.params.context.auxData?.isDefault)?.params.context.id;
  if (world) {
    const { answer, trace } = await run(c, sendPicture(route("sandbox"), token, "#abcdef"), "lane=sandbox", world);
    row("a sandboxed frame", allRejected(answer) && refusedInSender(trace) && !holds(answer.sent), traced(trace));
  } else row("a sandboxed frame", false, frameId ? "no script world in it" : "not made");
  await evaluate(`document.getElementById("smoke-no-origin")?.remove()`);

  // A page of another origin, framed by the app.
  const server = createServer((request, response) => { response.writeHead(200, { "content-type": "text/html" }); response.end("<!doctype html><title>another origin</title>"); });
  const listening = await new Promise((resolve) => { server.once("error", () => resolve(false)); server.listen(3002, () => resolve(true)); });
  if (listening) await framedPage(evaluate, "smoke-other-origin", { src: `${OTHER_ORIGIN}/` });
  const page = listening ? (await targets()).find((candidate) => candidate.url.startsWith(OTHER_ORIGIN)) : null;
  if (page) {
    const session = cdp(page.webSocketDebuggerUrl);
    await session.ready;
    await session.send("Network.enable");
    const picture = await run(session, sendPicture(route("other"), token, "#abcdee"), "lane=other");
    row(`${OTHER_ORIGIN} picture`, allRejected(picture.answer) && refusedInSender(picture.trace) && !holds(picture.answer.sent), traced(picture.trace));
    const bearer = { authorization: `Bearer ${api.token}` };
    const asks = [
      ["JSON POST", "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }],
      ["DELETE", "/api/pages/none", { method: "DELETE", headers: bearer }],
      ["GET of the API", "/api/workspaces", { headers: bearer }],
      ["GET of the page", "/index.html", {}],
    ];
    for (const [name, path, init] of asks) {
      const mark = `lane=${name.replaceAll(" ", "-")}`;
      const { answer, trace } = await run(session, sendOne(`app://osionos${path}?${mark}`, init), mark);
      row(`${OTHER_ORIGIN} ${name}`, answer === "rejected" && refusedInSender(trace), traced(trace));
    }
    // The one request it can still send: the scheme must refuse it, and the sender cannot read that.
    const form = await run(session, sendOne("app://osionos/api/auth/login?lane=form", { method: "POST", mode: "no-cors", body: "{}" }), "lane=form");
    rows.push({ pass: form.trace.sent === 1 && form.trace.answered.join() === "403", text: `${OTHER_ORIGIN} no-cors POST: ${traced(form.trace)}, read as ${form.answer}` });
    session.close();
  } else row(`${OTHER_ORIGIN}`, false, listening ? "the app did not frame it" : "port 3002 is taken");
  await evaluate(`document.getElementById("smoke-other-origin")?.remove()`);
  if (listening) await new Promise((resolve) => server.close(resolve));

  say("whiteboard-picture-refused-from-other-origins", rows.every((entry) => entry.pass), [...rows.map((entry) => entry.text), ...notJudged].join("; "));
}
