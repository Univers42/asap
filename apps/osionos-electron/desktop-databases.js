// The databases the owner attached, behind one queue: the "Attached databases" window and the
// app's /api/databases (files edition) both change them through here, so two attaches never
// race on mounts.json or on a router restart. An attach is kept only when the router can
// introspect the database; otherwise it is undone. Callers see id, name and engine, never a DSN.
const { performance } = require("node:perf_hooks");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { validMount, fieldsFromDsn, loadMounts, saveMounts, trustsLocalSqlServerCertificate, loopbackPortOf, fitsRouterEnv } = require("./desktop-mounts");

const { sqliteFilesIn } = require("./desktop-sqlite-folder");
const { openBatch } = require("./desktop-databases-batch");

// Caveat: 100 is ruling offer-no-dead-end ND8, measured on Linux only (0.6.18, fds.sh 100): 103
// SQLite mounts, 0 errors, 409 router fds after one schema and one list each. Engine mounts'
// sockets and the macOS soft limit are not measured; the router's own raise to 4096 (ND10) is
// what keeps 100 under a 256 soft limit, and ND13 checks it on a Mac before a release.
const MOUNTS_MAX = 100;
const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };
// Ruling offer-no-dead-end ND9: checked before every restart, so an over-long list never stops
// the router that is serving the current mounts.
const requireRouterEnvFits = (mounts) => {
  if (!fitsRouterEnv(mounts)) refuse(422, "These connection strings together are too long for ASAP's database router. Detach a database with a long connection string first.");
};

const CERTIFICATE_HINT = " ASAP checks a SQL Server's certificate unless every attached SQL Server is on this computer (127.0.0.1, localhost or ::1); one that signs its own certificate fails that check.";

// WHY: the router creates a missing SQLite file (and in WAL mode), so a mistyped path
// would attach an empty database of ASAP's making instead of the owner's file.
function requireExistingSqliteFile({ engine, file }) {
  if (engine !== "sqlite" || !file) return;
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw Object.assign(new Error(`There is no database file at ${file}.`), { status: 422 });
  }
}

const listed = (m) => ({ id: m.id, label: m.label, engine: m.engine });

// Caveat: the router reports a failed probe as text; "timed out" and "refused" are read from
// its wording, so an unfamiliar message is reported as "refused".
function probeClass(message) {
  if (/time(d)? ?out/i.test(message)) return "timeout";
  if (/resolve|unreachable|no route|dns/i.test(message)) return "unreachable";
  return "refused";
}

// file: where mounts are kept. safeStorage: Electron's, seals them. router(): the running
// router ({setMounts, probeMount}) or null. reservedPorts(): loopback ports ASAP itself holds.
// confirm({engine, name, where}): the owner's yes in a native dialog, for attaches the app's
// page asks for; script in that page cannot answer it, so it cannot make the router dial a host.
// chooseFolder(): the folder the owner picked in the system dialog, or null.
// confirmFolder({folder, names}): the owner's yes to attaching those files.
function createDatabases({ file, safeStorage, router, reservedPorts = () => [], confirm = async () => false, chooseFolder = async () => null, confirmFolder = async () => false }) {
  let last = Promise.resolve();
  const queued = (fn) => (...args) => {
    const run = last.then(() => fn(...args));
    last = run.catch(() => {});
    return run;
  };
  const running = () => {
    const r = router();
    if (!r) throw Object.assign(new Error("ASAP's database router is not available."), { status: 503 });
    return r;
  };
  const records = () => loadMounts(file, safeStorage);
  // WHY the second try: a MongoDB login usually lives in the "admin" database, and the form has
  // no field for it (measured 2026-12-11: MongoDB 7, user created in admin, first try refused).
  const attempts = (input) => (input.engine === "mongodb" && input.user && !input.authSource ? [input, { ...input, authSource: "admin" }] : [input]);
  const attach = queued(async (input) => {
    requireExistingSqliteFile(input);
    const current = records();
    // The shared root of every attach path (ruling local-engine-offer LE24).
    if (current.length >= MOUNTS_MAX) refuse(422, `ASAP keeps at most ${MOUNTS_MAX} attached databases.`);
    const tries = attempts(input).map((attempt) => validMount(attempt, reservedPorts()));
    for (const m of tries) requireRouterEnvFits([...current, m]);
    let mount, probe;
    for (mount of tries) {
      await running().setMounts([...current, mount]);
      probe = await running().probeMount(mount.id);
      if (probe.ok) break;
    }
    if (!probe.ok) {
      await running().setMounts(current);
      const hint = mount.engine === "mssql" && !trustsLocalSqlServerCertificate([...current, mount]) ? CERTIFICATE_HINT : "";
      throw Object.assign(new Error(`ASAP could not open this database: ${probe.message}${hint}`), { status: 422 });
    }
    const sealed = saveMounts(file, [...current, mount], safeStorage);
    return { mount: listed(mount), tables: probe.tables, sealed };
  });
  // One flag for the picker, the folder confirm and the launch offer (own-folder-offer OF7): two
  // boxes answered yes for one folder would otherwise both reach the queue.
  let asking = false;
  const whileAsking = async (fn) => {
    if (asking) refuse(409, "ASAP is already asking which folder to attach.");
    asking = true;
    try { return await fn(); } finally { asking = false; }
  };
  // Queued like attach and detach. The limit and the already-attached files are checked again
  // here because another attach may have landed while the owner was reading the dialog (OF8).
  const attachMany = queued(async (mounts, skipped) => {
    const current = records();
    const have = new Set(current.map((m) => m.dsn));
    const fresh = mounts.filter((m) => !have.has(m.dsn));
    const twice = mounts.filter((m) => have.has(m.dsn)).map((m) => ({ name: m.label, reason: "already_attached" }));
    if (current.length + fresh.length > MOUNTS_MAX) refuse(422, `ASAP keeps at most ${MOUNTS_MAX} attached databases.`);
    if (fresh.length === 0) return { attached: [], skipped: [...skipped, ...twice] };
    requireRouterEnvFits([...current, ...fresh]);
    const { opened, refused } = await openBatch(running(), current, fresh);
    if (opened.length > 0) saveMounts(file, [...current, ...opened], safeStorage);
    return { attached: opened.map(listed), skipped: [...skipped, ...twice, ...refused.map((m) => ({ name: m.label, reason: "could_not_open" }))] };
  });
  // The SQLite files of dir that are not attached yet, as mounts ready for attachMany.
  const newIn = (dir, systemId) => {
    const mounted = new Set(records().map((m) => m.dsn));
    const skipped = [];
    const mounts = [];
    for (const { name, file: path } of sqliteFilesIn(dir)) {
      if (mounted.has(path)) { skipped.push({ name, reason: "already_attached" }); continue; }
      try {
        mounts.push(validMount({ id: crypto.randomUUID(), engine: "sqlite", label: name, file: path, ...(systemId === undefined ? {} : { systemId }) }, []));
      } catch { skipped.push({ name, reason: "bad_name" }); }
    }
    return { mounts, skipped, fits: mounted.size + mounts.length <= MOUNTS_MAX, attachedCount: mounted.size };
  };
  return {
    records,
    list: () => records().map(listed),
    find: (id) => records().find((m) => m.id === String(id)) ?? null,
    attach,
    // The app's attach (Settings → Databases): one connection string, then the owner's yes.
    // systemId: the owner's system pick (Systems & data P1), kept only when the page sent one.
    async attachDsn({ engine, name, dsn, systemId }) {
      const fields = { ...fieldsFromDsn(String(engine ?? ""), dsn), ...(systemId === undefined ? {} : { systemId }) };
      const mount = validMount({ ...fields, id: crypto.randomUUID(), label: name }, reservedPorts());
      requireExistingSqliteFile({ engine: mount.engine, file: fields.file });
      const where = fields.file ?? `${fields.host}:${fields.port || "default port"}`;
      if (!(await confirm({ engine: mount.engine, name: mount.label, where }))) {
        throw Object.assign(new Error("The attach was declined in ASAP's dialog."), { status: 403 });
      }
      return attach({ ...fields, id: mount.id, label: mount.label });
    },
    // "Attach a folder" (ruling attach-folder): the owner picks the folder in the system dialog
    // (the page sends no path), sees the file names, and says yes once for all of them.
    attachFolder: ({ systemId } = {}) => whileAsking(async () => {
      const dir = await chooseFolder();
      if (!dir) refuse(403, "No folder was chosen.");
      const { mounts, skipped, fits, attachedCount } = newIn(dir, systemId);
      if (mounts.length === 0) return { attached: [], skipped };
      if (!fits) {
        refuse(422, `This folder holds ${mounts.length} new SQLite files and ${attachedCount} databases are attached; ASAP keeps at most ${MOUNTS_MAX}. Pick a smaller folder or detach some.`);
      }
      if (!(await confirmFolder({ folder: dir, names: mounts.map((m) => m.label) }))) refuse(403, "The attach was declined in ASAP's dialog.");
      return attachMany(mounts, skipped);
    }),
    // The launch offer (ruling own-folder-offer): dir comes from the main process, never from the
    // page. ask({folder, names}) answers "attach", "later" or "never" in a native box.
    // Answers {answer}: "nothing" (no new file, no box), "over" (would pass the limit, no box) or ask's.
    offerFolder: (dir, ask) => whileAsking(async () => {
      const { mounts, skipped, fits } = newIn(dir);
      if (mounts.length === 0) return { answer: "nothing" };
      if (!fits) return { answer: "over", count: mounts.length };
      const answer = await ask({ folder: dir, names: mounts.map((m) => m.label) });
      return answer === "attach" ? { answer, ...(await attachMany(mounts, skipped)) } : { answer };
    }),
    // For the launch offers of main (ruling local-engine-offer LE3, LE10): one native box at a
    // time across folders and engines, and the loopback ports a mount or ASAP itself already uses.
    // hasRoom(port): a login line in engine-logins.txt still names an unattached database there
    // (LE15–LE30), so a mount on that port does not take it.
    whileAsking,
    reservedPorts,
    loopbackPorts: (hasRoom = () => false) => [...reservedPorts(), ...records().map((m) => loopbackPortOf(m.dsn)).filter((port) => port && !hasRoom(port))],
    detach: queued(async (id) => {
      const next = records().filter((m) => m.id !== String(id));
      requireRouterEnvFits(next);
      await running().setMounts(next);
      saveMounts(file, next, safeStorage);
    }),
    // The app's "Test connection": {ok, ms, class?} as the bridge answers it.
    async probe(id) {
      const started = performance.now();
      const result = await running().probeMount(String(id));
      const ms = Math.round(performance.now() - started);
      return result.ok ? { ok: true, ms } : { ok: false, ms, class: probeClass(result.message) };
    },
  };
}

module.exports = { MOUNTS_MAX, createDatabases, probeClass };
