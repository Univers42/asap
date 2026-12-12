// The databases the owner attached, behind one queue: the "Attached databases" window and the
// app's /api/databases (files edition) both change them through here, so two attaches never
// race on mounts.json or on a router restart. An attach is kept only when the router can
// introspect the database; otherwise it is undone. Callers see id, name and engine, never a DSN.
const { performance } = require("node:perf_hooks");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { validMount, fieldsFromDsn, loadMounts, saveMounts, trustsLocalSqlServerCertificate } = require("./desktop-mounts");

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
function createDatabases({ file, safeStorage, router, reservedPorts = () => [], confirm = async () => false }) {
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
    let mount, probe;
    for (const attempt of attempts(input)) {
      mount = validMount(attempt, reservedPorts());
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
    detach: queued(async (id) => {
      const next = records().filter((m) => m.id !== String(id));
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

module.exports = { createDatabases, probeClass };
