// The web tab smoke's verdict rules (groot ADR 0111), kept apart from Electron so a plain
// `node --test` proves them: which checks may never be SKIP, when the tab must be offered, the
// memory budget, and the sum over the app's process tree.

/** Every check the web tab smoke reports, in order; one line each, whatever happens. */
export const WEB_TAB_CHECKS = [
  "web-tab-offered", "web-tab-nothing-before-open", "web-tab-loads-typed-address", "web-tab-page-sees-no-app",
  "web-tab-owner-may-open-loopback", "web-tab-public-page-cannot-reach-loopback",
  "web-tab-public-page-cannot-move-tab-to-loopback", "web-tab-router-unreachable",
  "web-tab-public-name-resolving-to-loopback", "web-tab-closes-clean", "web-tab-memory",
];
// BM1 and BM2 are the safety claims a release rests on. They need a real public page, so they
// can only run with an outside network: the three-OS tour has one and a SKIP there is a failed
// run; the local container has none and a SKIP there stays a SKIP.
const MUST_RUN = new Set(["web-tab-public-page-cannot-reach-loopback", "web-tab-public-page-cannot-move-tab-to-loopback", "web-tab-public-name-resolving-to-loopback"]);

/** A SKIP line, or a FAIL when the check may not be skipped in the host tour. */
export function skipLine(name, reason, tour) {
  return MUST_RUN.has(name) && tour ? `FAIL ${name} — may not be SKIP: ${reason}` : `SKIP ${name} — ${reason}`;
}

/**
 * BD6: the tab is offered exactly when the sandbox is on. The host tour is the release gate and
 * runs sandboxed, so there the tab must be offered. `exempt`: the tab is off because --no-sandbox
 * was proven, which is the reason its other checks give for their SKIP.
 */
export function offeredVerdict({ offered, noSandbox, tour }) {
  const sandbox = noSandbox === null ? "command line not readable" : `--no-sandbox ${noSandbox ? "present" : "absent"}`;
  const evidence = `offered ${offered}, ${sandbox}${tour ? ", host tour" : ""}`;
  if (tour || noSandbox !== true) return { ok: offered === true, exempt: false, evidence };
  return { ok: offered === false, exempt: offered === false, evidence };
}

export const OPEN_BUDGET_MB = 250;
export const AFTER_CLOSE_BUDGET_MB = 100;

/**
 * WM5 against ADR 0111's measured baselines (Linux 402 -> 505 -> 428 MB).
 * Caveat: the thresholds are budgets, not physics: a GC or cache moment moves a total by tens
 * of MB, and RSS (macOS, Windows) counts shared pages once per process, so totals over-state.
 */
export function memoryVerdict({ start, open, after, method }) {
  const added = open - start;
  const kept = after - start;
  const ok = added < OPEN_BUDGET_MB && kept < AFTER_CLOSE_BUDGET_MB;
  return { ok, evidence: `${method}: start ${start} MB, open ${open} MB (+${added}), after close ${after} MB (+${kept}); budgets +${OPEN_BUDGET_MB} open, +${AFTER_CLOSE_BUDGET_MB} after close` };
}

/** Sum of `kb` over `root` and every descendant in rows of { pid, ppid, kb, name }. */
export function treeTotal(rows, root) {
  const children = new Map();
  for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) || []), row]);
  const self = rows.find((row) => row.pid === root);
  if (!self) return null;
  const tree = [self];
  // Caveat: a recycled parent pid (Windows keeps a dead parent's id in its children) can pull an
  // unrelated process in; the root is the live browser, so only its own subtree is walked.
  for (let i = 0; i < tree.length; i++) tree.push(...(children.get(tree[i].pid) || []).filter((row) => row.pid !== root));
  return { kb: tree.reduce((sum, row) => sum + row.kb, 0), processes: tree };
}
