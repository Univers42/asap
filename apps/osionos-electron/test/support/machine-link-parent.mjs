// A stand-in app for test M-P6: it opens one machine link with real ssh and real timers, prints the
// link's pid file once the requested phase is reached, then idles until the test kills it with -9.
// Usage: node machine-link-parent.mjs '<json {machine, dataDir, extraArgs, env, phase}>'
import { readFileSync } from "node:fs";
import { createMachineLink } from "../../native/machineLink.mjs";
import { pidFile } from "../../native/machinePids.mjs";

const { machine, dataDir, extraArgs, env, phase } = JSON.parse(process.argv[2]);
const link = createMachineLink({ machine, dataDir, extraArgs, env });

const readPids = () => {
  try { return readFileSync(pidFile(dataDir, machine.id), "utf8").trim().split("\n").map(Number); } catch { return []; }
};
const poll = setInterval(() => {
  const pids = readPids();
  const reached = phase === "ready" ? link.state().state === "ready" : pids.length > 0;
  if (!reached || !pids.length) return;
  clearInterval(poll);
  process.stdout.write(`${JSON.stringify({ pids, state: link.state().state })}\n`);
  setInterval(() => {}, 60_000);
}, 50);
