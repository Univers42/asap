// Starts the in-app update of a running packaged app the way the top bar's Update button does
// (osionosDesktop.update.check, then install of the newest; groot ADR 0128), for the update probe
// on each OS (workflow osionos-desktop-update-probe.yml). The confirm box is native and the page
// cannot press it, by design: the caller answers it, then checks which version is installed and
// running. PROBE_EXPECT is the version the update must offer.
// Caveat: the install call is left pending here. The app restarts without the debugging port, so
// whether the update landed is the caller's check (installed version, new process), not this one.
import { cdp, pageTarget, sleep } from "./smoke-cdp.mjs";

const expect = process.env.PROBE_EXPECT ?? "";
if (!/^\d+\.\d+\.\d+$/.test(expect)) throw new Error("PROBE_EXPECT must be the version the update installs");
const c = cdp((await pageTarget()).webSocketDebuggerUrl);
await c.ready;
await sleep(5000);
async function evaluate(expression) {
  const { result } = await c.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression });
  if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "evaluate failed");
  return result?.result?.value;
}

const state = await evaluate("window.osionosDesktop?.update?.check() ?? null");
console.log(JSON.stringify({ check: state }));
if (!state?.supported || state.latest !== expect || !state.available) {
  console.error(`FAIL the app does not offer ${expect}`);
  process.exit(1);
}
await evaluate(`(() => {
  window.osionosDesktop.update.install(${JSON.stringify(expect)});
  return true;
})()`);
console.log(`PASS the update to ${expect} started; the confirm box is the caller's to answer`);
c.close();
