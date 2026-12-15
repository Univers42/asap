// Steps a–c of the machines smoke, and the add flow every later machine goes through: the Explorer's
// "Add a machine" row, the form filled field by field like a person, main's two boxes answered with
// the keyboard, and the POST the page sent read back from the page's own network log.
// Caveat: every wait is a bounded poll (until(): 250 ms steps); a host slower than a step's timeout
// reads FAIL, never a pass. The form's route kinds are the ones the page gives a new row (route 1
// "Wi-Fi", a fallback "LAN"); a change to those defaults reads FAIL at the first fill (noisy, safe).
import { sectionOf, until } from "./machines-page.mjs";
import { YES_SECOND } from "./machines-boxes.mjs";

const KINDS = ["Wi-Fi", "LAN"];
const dialog = `document.querySelector('[role="dialog"]')`;
export const dialogButton = (name) => `[...document.querySelectorAll('[role="dialog"] button')].find((n) => (n.getAttribute("aria-label") || n.textContent).trim() === ${JSON.stringify(name)})`;

// The section's visible text, or null when the Explorer shows no section by that title.
export const sectionText = (p, title) => p.text(sectionOf(title));

// The POST /api/systems the page sent after event index `mark`, and main's answer to it.
export async function postOutcome(c, mark, timeoutMs = 30_000) {
  return until(() => {
    const events = c.events.slice(mark);
    const sent = events.find((e) => e.method === "Network.requestWillBeSent" && e.params.request.method === "POST" && /\/api\/systems$/.test(e.params.request.url));
    if (!sent) return Promise.resolve(null);
    const answer = events.find((e) => e.method === "Network.responseReceived" && e.params.requestId === sent.params.requestId);
    return Promise.resolve(answer ? { body: JSON.parse(sent.params.request.postData ?? "null"), status: answer.params.response.status } : null);
  }, Boolean, timeoutMs);
}

// Opens the form and fills it: `hosts` are route 1, route 2 … in the order typed. Returns null, or
// what could not be filled.
export async function fillForm({ p }, { label, port, hosts, user = "node" }) {
  if (!(await p.press(p.byName("Add a machine")))) return "no Add a machine row";
  const filled = { name: await p.fill(p.byLabel("Name"), label), user: await p.fill(p.byLabel("User (optional)"), user), port: await p.fill(p.byLabel("Port"), String(port)) };
  for (const [index, host] of hosts.entries()) {
    if (index > 0 && !(await p.press(p.byName("Add a fallback route")))) return "no Add a fallback route button";
    filled[`route${index + 1}`] = await p.fill(p.byAria(`Address of route ${index + 1} (${KINDS[index]})`), host);
  }
  return Object.values(filled).every(Boolean) ? null : `not filled: ${JSON.stringify(filled)}`;
}

// Presses "Add machine" and answers each box main opens with the keys in `answers`.
export async function submit({ p, c, box }, answers) {
  const mark = c.events.length;
  box.settle();
  if (!(await p.press(dialogButton("Add machine")))) return { problem: "no Add machine button" };
  const boxes = [];
  for (const keys of answers) boxes.push(await box.answer(keys));
  const post = await postOutcome(c, mark);
  // The form closes on success and stays open with its alert line on a refusal.
  const form = await until(() => p.evaluate(`(() => { const d = ${dialog}; return d ? { open: true, alert: d.querySelector('[role="alert"]')?.innerText ?? null } : { open: false }; })()`), (f) => f && (!f.open || f.alert), 10_000);
  return { boxes, post, form };
}

// One machine added the way a person does, both boxes accepted; resolves to its id, or null.
export async function addMachine(ctx, machine) {
  const problem = await fillForm(ctx, machine);
  if (problem) return { problem };
  const outcome = await submit(ctx, [YES_SECOND, YES_SECOND]);
  return { ...outcome, id: outcome.post?.body ? await idOf(ctx.p, machine.label) : null };
}

async function idOf(p, label) {
  const listed = await until(() => p.api("GET", "/api/systems"), (r) => r?.body?.systems?.some((s) => s.label === label), 10_000);
  return listed?.body?.systems?.find((s) => s.label === label)?.id ?? null;
}

// Waits for a machine's section to read `words`, every one of them; returns the last text read.
export const sectionReads = (p, title, words, timeoutMs) => until(() => sectionText(p, title), (text) => typeof text === "string" && words.every((word) => text.includes(word)), timeoutMs);

export async function stepsAdd(ctx) {
  const { p, fx, say, info } = ctx;
  await p.scheme("light");
  // a. The Explorer as a person first sees it.
  const sections = await until(() => p.evaluate(`[...document.querySelectorAll("section[aria-label]")].map((s) => s.getAttribute("aria-label"))`), (list) => list?.includes("This computer"), 20_000);
  const row = await p.evaluate(`Boolean(${p.byName("Add a machine")})`);
  const dark = await p.evaluate(`matchMedia("(prefers-color-scheme: dark)").matches`);
  say("explorer-lists-this-computer-and-add-row", sections?.includes("This computer") && row === true, `sections ${JSON.stringify(sections)}, Add a machine row ${row}, page reads dark ${dark}`);
  ctx.shotA = await p.shot("explorer");

  // b. The form: route 1 R, route 2 the dead address, then route 2 moved up so the dead one goes first.
  const problem = await fillForm(ctx, { label: "Studio", port: fx.port, hosts: [fx.addresses.r, fx.addresses.dead] });
  const moved = !problem && await p.press(p.byAria("Move route 2 (LAN) up"));
  const shown = await until(() => p.evaluate(`[1, 2].map((n) => [...document.querySelectorAll('[aria-label^="Address of route ' + n + ' "]')].map((i) => i.getAttribute("aria-label") + "=" + i.value)[0])`), (list) => list?.[0]?.includes(fx.addresses.dead), 5000);
  say("form-filled-and-reordered", !problem && moved && shown?.[0] === `Address of route 1 (LAN)=${fx.addresses.dead}` && shown?.[1] === `Address of route 2 (Wi-Fi)=${fx.addresses.r}`, problem ?? `after ▲ on route 2: ${JSON.stringify(shown)}`);
  await p.shot("modal");

  // c. Submit; box 1 lists the routes, box 2 the fingerprint; both accepted.
  const outcome = await submit(ctx, [YES_SECOND, YES_SECOND]);
  const sent = outcome.post?.body;
  const order = sent?.routes?.map((route) => `${route.name} ${route.host}`);
  say("post-carries-the-reordered-routes", JSON.stringify(order) === JSON.stringify([`LAN ${fx.addresses.dead}`, `Wi-Fi ${fx.addresses.r}`]) && sent?.port === fx.port && sent?.user === "node", `boxes ${JSON.stringify(outcome.boxes)}, POST ${outcome.post?.status} ${JSON.stringify(sent)}`);
  const text = await sectionReads(p, "Studio", ["Connected", "Wi-Fi"], 25_000);
  ctx.studio = await idOf(p, "Studio");
  const listed = (await p.api("GET", "/api/systems"))?.body?.systems?.find((s) => s.id === ctx.studio);
  say("machine-ready-on-route-2", listed?.state === "ready" && listed?.route === "Wi-Fi" && /Connected/.test(text ?? "") && /Wi-Fi/.test(text ?? ""), `api ${JSON.stringify(listed)}, section ${JSON.stringify(text)}`);
  info("form-after-add", JSON.stringify(outcome.form));
  await p.shot("ready");
}
