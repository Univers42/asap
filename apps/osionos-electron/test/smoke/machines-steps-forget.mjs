// Steps i–k of the machines smoke: a machine declined in box 1 leaves nothing behind and starts
// no ssh; machine 1 forgotten takes its section, its ssh child and its pinned key with it; then
// the totals over the page and every files frame.
// Caveat: the decline's "no ssh started" rests on a 50 ms /proc sampler (machines-procs.mjs): an
// ssh shorter than that is not seen (under-reports). Every wait is a bounded poll; a host slower
// than a step's bound reads FAIL, never a pass.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { report, pick, sleep } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { CANCEL } from "./machines-boxes.mjs";
import { tabTitles } from "./machines-frames.mjs";
import { TEXT_NAME } from "./machines-fixture.mjs";
import { appListeners, sshProcesses, sshSampler } from "./machines-procs.mjs";
import { dialogButton, fillForm, sectionText, submit } from "./machines-steps-add.mjs";

const MACHINES_DIR = "/tmp/home/.config/osionos/files-edition/machines";
const pinned = () => { try { return readdirSync(MACHINES_DIR).filter((name) => name.endsWith(".known_hosts")); } catch { return []; } };
const systems = async (p) => (await p.api("GET", "/api/systems"))?.body?.systems ?? [];
// The one refusal the run provokes on purpose: box 1 declined in step i.
export const EXPECTED_HTTP = new Set(["POST 403 app://osionos/api/systems"]);

async function decline(ctx) {
  const { p, fx, say } = ctx;
  const before = pinned();
  const problem = await fillForm(ctx, { label: "Declined", port: fx.port, hosts: [fx.addresses.r] });
  const sampler = sshSampler();
  const outcome = problem ? { problem } : await submit(ctx, [CANCEL]);
  // Main answers a decline before any scan; this window would catch a late keyscan or ssh.
  await sleep(1500);
  const started = sampler.stop();
  say("declined-add-starts-no-ssh", !problem && started.length === 0, problem ?? `box ${JSON.stringify(outcome.boxes)}, ssh/ssh-keyscan started: ${JSON.stringify(started)}`);
  const alert = outcome.form?.alert ?? "";
  say("declined-add-answers-403-and-says-so", outcome.post?.status === 403 && /You declined this machine/.test(alert), `POST ${outcome.post?.status}, form alert ${JSON.stringify(alert)}`);
  await p.press(dialogButton("Cancel"));
  await until(() => p.evaluate(`!document.querySelector('[role="dialog"]')`), Boolean, 5000);
  const listed = (await systems(p)).map((s) => s.label);
  const section = await sectionText(p, "Declined");
  const after = pinned();
  say("declined-add-leaves-no-record", !listed.includes("Declined") && section === null && after.length === before.length, `systems ${JSON.stringify(listed)}, section ${section === null ? "absent" : "shown"}, pinned keys ${before.length} -> ${after.length}`);
}

async function forget(ctx) {
  const { p, fr, say, info, studio } = ctx;
  if (!studio) return say("forget-machine", false, "no machine from step c");
  await p.press(p.byName("Forget Studio"));
  const confirmed = await p.press(dialogButton("Forget"));
  const gone = await until(() => sectionText(p, "Studio"), (text) => text === null, 10_000);
  const listed = (await systems(p)).map((s) => s.id);
  say("forget-removes-section-and-record", confirmed && gone === null && !listed.includes(studio), `confirmed ${confirmed}, section ${gone === null ? "gone" : "still shown"}, record ${listed.includes(studio) ? "kept" : "gone"}`);
  // The file tab of step e, that pane only: its target gone (tab closed), or its page saying the file is gone.
  const filePane = ctx.filePane;
  const pane = filePane ? await until(async () => {
    if (!(await fr.live()).some((frame) => frame.id === filePane.id)) return "closed";
    const text = await fr.evaluate(filePane, "document.body.innerText").catch(() => "");
    return /This file is gone/.test(text) ? "says the file is gone" : null;
  }, Boolean, 10_000) : null;
  const tabs = await p.evaluate(tabTitles);
  say("forget-ends-the-file-tab", Boolean(pane), filePane ? `${ctx.fileName ?? TEXT_NAME} tab ${pane ?? "neither closed nor saying the file is gone"}; tabs ${JSON.stringify(tabs)}` : "no file pane from step e");
  const left = await until(() => Promise.resolve(sshProcesses().filter((proc) => proc.args.includes(`HostKeyAlias=asap-${studio}`))), (list) => list.length === 0, 5000);
  say("forget-ends-the-ssh-child", left.length === 0, `${left.length} ssh left for asap-${studio}`);
  const key = join(MACHINES_DIR, `${studio}.known_hosts`);
  say("forget-drops-the-pinned-key", !existsSync(key), `${key} ${existsSync(key) ? "still there" : "gone"}; pinned now ${JSON.stringify(pinned())}`);
  info("pinned-keys-left", `${pinned().length} (Roam and Bare stay)`);
}

// Every HTTP answer ≥ 400 on one CDP session, with its method.
function failures(events) {
  const method = new Map(events.filter((e) => e.method === "Network.requestWillBeSent").map((e) => [e.params.requestId, e.params.request.method]));
  return events.filter((e) => e.method === "Network.responseReceived" && e.params.response.status >= 400)
    .map((e) => `${method.get(e.params.requestId) ?? "?"} ${e.params.response.status} ${e.params.response.url}`);
}

function totals(ctx) {
  const { c, fr, say, info } = ctx;
  const events = [...c.events, ...fr.events()];
  const lines = events.map(pick).filter(Boolean);
  const errors = lines.filter((line) => /^(exception|console\.error|network failed)/.test(line));
  const csp = lines.filter((line) => /Content Security Policy|Content-Security-Policy/i.test(line));
  const http = [...failures(c.events), ...failures(fr.events())];
  say("errors", errors.length === 0, `${errors.length}${errors.length ? `: ${errors.slice(0, 5).join(" | ")}` : ""}`);
  say("csp-violations", csp.length === 0, `${csp.length}${csp.length ? `: ${csp.slice(0, 5).join(" | ")}` : ""}`);
  const unexpected = http.filter((line) => !EXPECTED_HTTP.has(line));
  say("http-answers-400-and-up", unexpected.length === 0 && http.includes([...EXPECTED_HTTP][0]), `all: ${JSON.stringify(http)}; expected: the declined add's ${[...EXPECTED_HTTP][0]}`);
  const { main, listeners } = appListeners();
  say("no-tcp-listener", Boolean(main) && listeners.length === 0, `app main ${main}, ${listeners.length} listeners ${listeners.join(" ")}`);
  const mem = report("files edition, two machines linked, one tab");
  info("pss-total", `${/PACKAGE TOTAL\s+PSS\s+([\d.]+)/.exec(mem)?.[1]} MiB`);
  return { lines, mem };
}

export async function stepsDecline(ctx) { await decline(ctx); }

export async function stepsForget(ctx) {
  await forget(ctx);
  return totals(ctx);
}
