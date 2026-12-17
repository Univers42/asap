// Presses the top bar's Update button in a running packaged app, after checking that the app
// offers PROBE_EXPECT (osionosDesktop.update.check; groot ADR 0128), for the update probe
// on each OS (workflow osionos-desktop-update-probe.yml). The confirm box is native and the page
// cannot press it, by design: the caller answers it, then checks which version is installed and
// running.
// Caveat: the button's install call is left pending here. The app restarts without the debugging port, so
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
// The top bar's own button, so the shipped renderer's click handler is what asks for the update.
const pressed = await evaluate(`(() => {
  const button = document.querySelector('button[aria-label="Update ASAP Local to the newest release"]');
  if (!button) return false;
  button.click();
  return true;
})()`);
if (!pressed) {
  console.error("FAIL the top bar shows no desktop Update button");
  process.exit(1);
}
console.log(`PASS Update pressed for ${expect}; the confirm box is the caller's to answer`);
c.close();
