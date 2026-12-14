// Steps g and h of the machines smoke, and the two dark-theme shots.
// g (MS34): a machine whose route 1 later answers as another machine. It is added while W (route 1)
// is silent, so the scan pins R2's key; once its link has been ready for 10 s, W starts and the
// app's ssh child is ended, the sweep dials W first, finds the wrong key, skips it with a note and
// comes back on route 2. W's DEBUG1 log must show the connection and no login attempt.
// h: a machine whose sshd does not accept the client key reads needs-key with a Connect button.
// Caveat: the renderer re-reads /api/systems on a 5 s / 30 s poll, so the note is awaited up to
// 45 s; a slower host reads FAIL. Ending the ssh child stands in for a network change: a real
// roam drops the link through a timeout, which this does not exercise.
import { readFileSync } from "node:fs";
import { sleep } from "./smoke-cdp.mjs";
import { until } from "./machines-page.mjs";
import { sshProcesses } from "./machines-procs.mjs";
import { addMachine, dialogButton, sectionReads, sectionText } from "./machines-steps-add.mjs";

const W_LOG = "/out/w-sshd.log";
const NEEDS_KEY = "This machine does not accept your SSH key yet. Add your public key (~/.ssh/id_ed25519.pub on this computer) to ~/.ssh/authorized_keys on it. Then press Connect.";
// MW16: the options line a person puts before their key, what it limits, and the browse-only one.
const KEY_LINES = [
  "Put this in front of your public key, on the same line, followed by a space:",
  'restrict,command="internal-sftp -p open,close,read,write,lstat,stat,fstat,fsetstat,opendir,readdir,realpath,mkdir,remove,rmdir,rename,posix-rename,fsync,hardlink,statvfs"',
  "This limits the key to file access, with no shell. It can still change any file your account can on that machine.",
  'Use restrict,command="internal-sftp -R" to let ASAP read and never write.',
];
const NOTE = "Wi-Fi answered as another machine and is skipped.";
const record = async (p, id) => (await p.api("GET", "/api/systems"))?.body?.systems?.find((s) => s.id === id);

async function roam(ctx) {
  const { p, fx, say, info } = ctx;
  const added = await addMachine(ctx, { label: "Roam", port: fx.port, hosts: [fx.addresses.w, fx.addresses.r2] });
  const first = await sectionReads(p, "Roam", ["Connected", "LAN"], 25_000);
  say("roam-machine-ready-on-route-2", /Connected/.test(first ?? "") && /LAN/.test(first ?? ""), `POST ${added.post?.status ?? added.problem}, section ${JSON.stringify(first)}`);
  if (!added.id) return;
  // The link sweeps its routes only when it drops after 10 s of being ready (machineLink.mjs);
  // a drop sooner reads offline by design, so the drop waits past that rule.
  await sleep(11_000);
  await fx.startW();
  const child = sshProcesses().find((proc) => proc.comm === "ssh" && proc.args.includes(`HostName=${fx.addresses.r2}`));
  if (child) process.kill(child.pid, "SIGTERM");
  const text = await sectionReads(p, "Roam", [NOTE, "LAN"], 45_000);
  const listed = await record(p, added.id);
  say("roam-skips-the-other-machine-with-a-note", Boolean(child) && text?.includes(NOTE) && listed?.state === "ready" && listed?.route === "LAN", `ended ssh ${child?.pid ?? "none"}; api ${JSON.stringify(listed)}; section ${JSON.stringify(text)}`);
  const log = (() => { try { return readFileSync(W_LOG, "utf8"); } catch { return ""; } })();
  const login = log.split("\n").filter((line) => /userauth|Accepted|Failed/.test(line));
  say("other-machine-sees-no-login-attempt", /Connection from/.test(log) && login.length === 0, `${W_LOG}: ${log.split("\n").filter(Boolean).length} lines, "Connection from" ${/Connection from/.test(log)}, login lines ${JSON.stringify(login.slice(0, 3))}`);
  info("w-log-tail", JSON.stringify(log.split("\n").filter(Boolean).slice(-6)));
}

async function needsKey(ctx) {
  const { p, fx, say } = ctx;
  const added = await addMachine(ctx, { label: "Bare", port: fx.port, hosts: [fx.addresses.n] });
  const text = await sectionReads(p, "Bare", [NEEDS_KEY, ...KEY_LINES], 25_000);
  const connect = await p.evaluate(`[...(document.querySelector('section[aria-label="Bare"]')?.querySelectorAll("button") ?? [])].some((b) => b.textContent.trim() === "Connect")`);
  const listed = added.id ? await record(p, added.id) : null;
  const missing = [NEEDS_KEY, ...KEY_LINES].filter((line) => !text?.includes(line));
  say("needs-key-line-and-connect-button", missing.length === 0 && connect === true, `POST ${added.post?.status ?? added.problem}, api state ${listed?.state}, Connect button ${connect}, missing ${JSON.stringify(missing)}, section ${JSON.stringify(text)}`);
  await p.shot("needs-key");
}

async function darkShots(ctx) {
  const { p, say } = ctx;
  await p.scheme("dark");
  const dark = await until(() => p.evaluate(`matchMedia("(prefers-color-scheme: dark)").matches`), Boolean, 3000);
  await sleep(500);
  const sections = await sectionText(p, "Roam");
  await p.shot("explorer-dark");
  await p.press(p.byName("Add a machine"));
  const open = await until(() => p.evaluate(`Boolean(document.querySelector('[role="dialog"]'))`), Boolean, 5000);
  await p.shot("modal-dark");
  await p.press(dialogButton("Cancel"));
  const closed = await until(() => p.evaluate(`!document.querySelector('[role="dialog"]')`), Boolean, 5000);
  await p.scheme("light");
  say("dark-theme-shots", dark && Boolean(sections) && open && closed, `page dark ${dark}, machine section shown ${Boolean(sections)}, modal opened ${open}, closed by Cancel ${closed}`);
}

export async function stepsRoam(ctx) {
  await roam(ctx);
  await needsKey(ctx);
  await darkShots(ctx);
}
