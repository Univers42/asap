"use strict";
// The stubs both engine-login offer suites drive offerEngines with: a store over a fake router, a
// fake engine-logins.txt, and one launch's boxes recorded.
const path = require("node:path");
const { createDatabases } = require("../desktop-databases");
const { saveMounts } = require("../desktop-mounts");
const { offerEngines } = require("../desktop-engine-offer");

const PASSWORD = "Fake-pw#7%q";
const POSTGRES = `postgres 127.0.0.1:5432 user me password ${PASSWORD} database app,shop`;
const uuid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const remote = (i) => ({ id: uuid(i), engine: "postgresql", label: `r${i}`, dsn: `postgres://u:p@db.example.com:5432/r${i}` });
const only = (port) => async (host, p) => host === "127.0.0.1" && p === port;

// root: () => the suite's temporary directory, made in its before().
function engineOfferStubs(root) {
  let n = 0;
  // The router stands in for the bridge: failing(mount) decides a probe, and a failure echoes the
  // whole DSN, password included, the way a careless driver message would.
  function store({ mounts = [], failing = () => false, gate = null } = {}) {
    const file = path.join(root(), `mounts-${++n}.json`);
    if (mounts.length) saveMounts(file, mounts, null);
    const router = {
      current: [], order: [],
      async setMounts(list) { this.current = list; },
      async probeMount(id) {
        const m = this.current.find((x) => x.id === id);
        this.order.push(m.dsn);
        if (gate) await gate;
        return failing(m) ? { ok: false, message: `could not connect to ${m.dsn}` } : { ok: true, tables: 1 };
      },
    };
    const databases = createDatabases({ file, safeStorage: null, router: () => router, reservedPorts: () => [] });
    return { databases, router, declinedFile: path.join(root(), `declined-${n}.json`) };
  }
  return { store };
}

const fakeLogins = (text, reason, stamp = "1:2:3:4") => {
  const file = { file: "/Docs/ASAP Databases/engine-logins.txt", reads: 0, mayExist: () => true, stamp: () => stamp };
  file.read = async () => { file.reads += 1; return text ? { text } : reason ? { reason } : {}; };
  return file;
};

function run({ s, logins, replies = [], connect = only(5432), table, room = 4, databases = s.databases }) {
  const seen = { asked: [], logins: [], results: [], opened: [], log: [] };
  const answer = async () => replies[seen.asked.length + seen.logins.length - 1] ?? "later";
  return offerEngines({
    room, declinedFile: s.declinedFile, databases, logins, inKeychain: () => true, connect, table,
    ask: (q) => { seen.asked.push(q); return answer(); },
    askLogin: (q) => { seen.logins.push(q); return answer(); },
    showResult: async (r) => { seen.results.push(r); },
    openAttach: (fill) => seen.opened.push(fill), log: (...l) => seen.log.push(l.join(" ")),
  }).then((shown) => ({ shown, ...seen }));
}

const attachedNames = (s) => s.databases.records().map((m) => m.dsn.slice(m.dsn.lastIndexOf("/") + 1));

module.exports = { PASSWORD, POSTGRES, uuid, remote, only, engineOfferStubs, fakeLogins, run, attachedNames };
