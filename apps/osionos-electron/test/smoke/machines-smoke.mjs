// The machines smoke (native-smoke.sh machines): the files edition linking machines over SSH the
// way a person does it, driven over CDP on the real app, with main's boxes answered by keyboard
// and private sshds standing in for the machines (machines-fixture.mjs).
// Order: add (a–c), a folder and a file (d–f), the writes, deletes and the arm gate on it
// (machines-steps-write/-hold/-delete/-arm), the decline (i) while only machine 1 is linked so
// no other link's reconnect is mistaken for an ssh it started, roaming and needs-key (g, h), the
// dark shots, copy and cut between Studio and Roam by keys (machines-steps-clip) and by a drag
// (machines-steps-drag), a drag between This computer and Roam both ways plus an Escaped drag's
// replay refused (machines-steps-drag-disk, MW83), a browse-only machine read-only with its why
// (MW37), a machine HTML page in the web tab (machines-steps-web), forget and the totals (j, k).
// Verdicts: PASS|FAIL|INFO <check> — <evidence>.
// Caveat: the page is awaited for 30 s after boot; a slower host reads FAIL at step a.
import { writeFileSync } from "node:fs";
import { cdp, pageTarget } from "./smoke-cdp.mjs";
import { page, until } from "./machines-page.mjs";
import { frames } from "./machines-frames.mjs";
import { boxes } from "./machines-boxes.mjs";
import { startMachines } from "./machines-fixture.mjs";
import { stopApp } from "./machines-procs.mjs";
import { stepsAdd } from "./machines-steps-add.mjs";
import { stepsFolder } from "./machines-steps-folder.mjs";
import { stepsWrite } from "./machines-steps-write.mjs";
import { stepsHold, stepsViewer } from "./machines-steps-hold.mjs";
import { stepsDelete } from "./machines-steps-delete.mjs";
import { stepsArm } from "./machines-steps-arm.mjs";
import { stepsRoam } from "./machines-steps-roam.mjs";
import { stepsClip } from "./machines-steps-clip.mjs";
import { stepsWeb } from "./machines-steps-web.mjs";
import { stepsDecline, stepsForget } from "./machines-steps-forget.mjs";

const OUT = "/out";
const SHOTS = process.env.SMOKE_SHOTS || OUT;
const verdicts = [];
const say = (name, pass, detail) => verdicts.push(`${pass ? "PASS" : "FAIL"} ${name} — ${detail}`);
const info = (name, detail) => verdicts.push(`INFO ${name} — ${detail}`);
const skip = (name, detail) => verdicts.push(`SKIP ${name} — ${detail}`);

const fx = await startMachines(`${OUT}/w-sshd.log`);
let c = null;
let fr = null;
let tail = { lines: [], mem: "[mem] not measured" };
try {
  c = cdp((await pageTarget()).webSocketDebuggerUrl);
  await c.ready;
  for (const domain of ["Runtime", "Log", "Network", "Page"]) await c.send(`${domain}.enable`);
  const p = page(c, SHOTS);
  fr = frames(p);
  const booted = await until(() => p.evaluate(`Boolean(${p.byName("Add a machine")})`), Boolean, 30_000);
  if (!booted) say("app-booted", false, "no Add a machine row within 30 s");
  const ctx = { p, c, fr, fx, box: boxes(), say, info, skip, shots: SHOTS };
  ctx.box.settle();
  await stepsAdd(ctx);
  await stepsFolder(ctx);
  await stepsWrite(ctx);
  await stepsHold(ctx);
  await stepsDelete(ctx);
  await stepsArm(ctx);
  await stepsDecline(ctx);
  await stepsRoam(ctx);
  await stepsClip(ctx);
  await stepsViewer(ctx);
  await stepsWeb(ctx);
  tail = await stepsForget(ctx);
} catch (error) {
  say("driver", false, `threw: ${error?.stack?.split("\n").slice(0, 3).join(" ") ?? error}`);
} finally {
  await fx.stop().catch(() => undefined);
  fr?.close();
  c?.close();
}

const summary = [...verdicts, tail.mem].join("\n");
writeFileSync(`${OUT}/machines-summary.txt`, summary);
writeFileSync(`${OUT}/machines-events.txt`, tail.lines.join("\n"));
console.log(summary);
stopApp();
process.exit(verdicts.some((line) => line.startsWith("FAIL")) ? 1 : 0);
