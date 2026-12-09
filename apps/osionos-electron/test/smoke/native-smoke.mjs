// ASAP Local desktop smoke (groot ADR 0091 L9/L22), run by native-smoke.sh inside native.Dockerfile: drive the running Electron app over CDP,
// collect console/CSP/exception/network failures, sign the owner up from inside the page
// (the real app:// -> bridge cross-origin path), screenshot, and sum PSS for every process.
// Caveat: PSS is sampled once per phase; a spike between samples is not seen.
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { cdp, pageTarget, pick, report, sleep } from "./smoke-cdp.mjs";

const OUT = process.env.SMOKE_OUT || "/out";

const target = await pageTarget();
const c = cdp(target.webSocketDebuggerUrl);
await c.ready;
await c.send("Runtime.enable"); await c.send("Log.enable"); await c.send("Network.enable"); await c.send("Page.enable");
await c.send("Page.reload", { ignoreCache: true });
await sleep(15000);
const memIdle = report("idle, app loaded");

const signup = await c.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(async () => {
  const email = "owner" + Date.now() + "@gmail.com", password = "OwnerPass123!x";
  const h = { "content-type": "application/json" };
  const out = {};
  for (const [step, path] of [["register", "/api/auth/register"], ["login", "/api/auth/login"]]) {
    try {
      const r = await fetch("http://127.0.0.1:4000" + path, { method: "POST", headers: h, credentials: "include", body: JSON.stringify({ email, password, username: "owner" }) });
      out[step] = r.status + " " + (await r.text()).slice(0, 80);
    } catch (e) { out[step] = "THREW " + e.message; }
  }
  out.email = email; out.password = password;
  return out;
})()` });
const creds = signup.result?.result?.value || {};
const uiLogin = await c.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, expression: `(async () => {
  const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); };
  const email = document.querySelector('input[type="email"]'), password = document.querySelector('input[type="password"]');
  if (!email || !password) return "no login form";
  set(email, ${JSON.stringify(creds.email)}); set(password, ${JSON.stringify(creds.password)});
  const submit = document.querySelector('button[type="submit"]');
  if (!submit) return "no submit button";
  submit.click();
  return "submitted";
})()` });
await sleep(20000);
const shot = await c.send("Page.captureScreenshot", { format: "png" });
writeFileSync(`${OUT}/screen.png`, Buffer.from(shot.result.data, "base64"));
const where = await c.send("Runtime.evaluate", { returnByValue: true, expression: "document.title + ' | ' + (document.querySelector('[data-testid], nav, aside')?.tagName || 'no-nav') + ' | inputs:' + document.querySelectorAll('input').length" });
const memAfter = report("after owner signs in through the form");

const lines = c.events.map(pick).filter(Boolean);
const csp = lines.filter((l) => /Content Security Policy|Content-Security-Policy|\[Report Only\]/i.test(l));
const cors = lines.filter((l) => /CORS|cors|blocked/i.test(l));
const errors = lines.filter((l) => /^(exception|console\.error|network failed|http )/.test(l));
const summary = [
  `edition run: ${process.env.SMOKE_LABEL || "?"}`,
  `signup from the page: register ${creds.register?.slice(0, 3)}, login ${creds.login?.slice(0, 3)}`,
  `form login: ${uiLogin.result?.result?.value}; page now: ${where.result?.result?.value}`,
  `CSP reports: ${csp.length}`, ...csp.slice(0, 40).map((l) => `  ${l}`),
  `CORS/blocked: ${cors.length}`, ...cors.slice(0, 20).map((l) => `  ${l}`),
  `errors: ${errors.length}`, ...errors.slice(0, 40).map((l) => `  ${l}`),
  memIdle, memAfter,
].join("\n");
const budgetMiB = Number(process.env.NATIVE_SMOKE_BUDGET_MIB || 800);
const totalOf = (block) => Number(/PACKAGE TOTAL\s+PSS\s+([\d.]+)/.exec(block)?.[1] || Infinity);
const verdicts = [
  [creds.register?.startsWith("200") && creds.login?.startsWith("200"), "owner-signup", `register ${creds.register?.slice(0, 3)}, login ${creds.login?.slice(0, 3)} from app://osionos`],
  [String(where.result?.result?.value).startsWith("Home"), "workspace-opens", String(where.result?.result?.value)],
  [csp.length === 0, "csp-violations", `${csp.length}`],
  [cors.length === 0, "cors-blocked", `${cors.length}`],
  [errors.length === 0, "errors", `${errors.length}`],
  [totalOf(memAfter) <= budgetMiB, "ram-budget", `${totalOf(memAfter)} MiB signed in (budget ${budgetMiB})`],
].map(([ok, name, evidence]) => `${ok ? "PASS" : "FAIL"} ${name} — ${evidence}`);
writeFileSync(`${OUT}/summary.txt`, `${summary}\n${verdicts.join("\n")}`);
console.log(verdicts.join("\n"));
if (verdicts.some((v) => v.startsWith("FAIL"))) process.exitCode = 1;
writeFileSync(`${OUT}/events.txt`, lines.join("\n"));
console.log(summary);
c.close();
execFileSync("sh", ["-c", "kill -TERM $(pgrep -f 'electron/dist/electron' | head -1) 2>/dev/null || true"]);
process.exit(process.exitCode ?? 0);
