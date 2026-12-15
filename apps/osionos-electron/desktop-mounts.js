// Databases the owner attaches to ASAP Local (groot ADR 0091 L19/L20). The router dials only the
// mounts written here: no HTTP adapter, never the suite's own loopback ports. Credentials are
// sealed with Electron safeStorage (the OS keychain) when it is available; otherwise a 0600 file,
// and the caller warns the owner. They reach the router child's env alone.
const path = require("node:path");
const { sealedFiles } = require("./desktop-seal");

const ENGINES = Object.freeze({
  postgresql: { scheme: "postgres", port: 5432 },
  mysql: { scheme: "mysql", port: 3306 },
  mariadb: { scheme: "mysql", port: 3306 },
  mongodb: { scheme: "mongodb", port: 27017 },
  mssql: { scheme: "mssql", port: 1433 },
  redis: { scheme: "redis", port: 6379 },
  sqlite: { scheme: null, port: null },
});
const MOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$|^\[[0-9A-Fa-f:.]+\]$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

// The loopback port and database name a stored DSN dials, or null (a file, or another computer).
// Every loopback spelling counts, so a database attached as "localhost" is not offered again as
// 127.0.0.1. SQL Server's DSN keeps the name as typed; the others percent-encode it (mountDsn).
function loopbackDatabaseOf(dsn) {
  const text = String(dsn ?? "");
  if (!text.includes("://")) return null;
  const address = text.slice(Math.max(text.lastIndexOf("@"), text.indexOf("://") + 2) + 1);
  const match = /^(\[[^\]]+\]|[A-Za-z0-9.-]+):(\d+)(?:\/([^?#]*))?/.exec(address);
  if (!match || !LOOPBACK.has(match[1])) return null;
  let database = match[3] ?? "";
  if (!text.startsWith("mssql:")) { try { database = decodeURIComponent(database); } catch { /* kept as stored: it then matches no typed name */ } }
  return { port: Number(match[2]), database };
}
const loopbackPortOf = (dsn) => loopbackDatabaseOf(dsn)?.port ?? null;

function fail(message) { throw Object.assign(new Error(message), { status: 422 }); }

// The host as a DSN writes it (an IPv6 address in brackets), or a 422.
function hostOf(typed) {
  const trimmed = String(typed ?? "").trim();
  const host = trimmed.includes(":") && !trimmed.startsWith("[") ? `[${trimmed}]` : trimmed;
  if (!HOST.test(host)) fail("Host must be a host name or an IP address.");
  return host;
}

// A name the owner gives a database, a system or a route: 1 to 80 characters unless the caller
// asks for fewer. Names reach native dialogs, so control and format characters (U+202E reorders a
// line, U+200B hides) and line or paragraph separators are refused (ruling systems-p1 S5).
// Look-alike letters stay: no trust reads a name.
// A control, format (U+202E reorders what follows) or line-break character in a shown name.
const HIDDEN = "[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]";
const hasHiddenCharacter = (text) => new RegExp(HIDDEN, "u").test(text);
// A text a native box must show as it is (a path from another machine): each such character written out.
const showHidden = (text) => String(text).replace(new RegExp(HIDDEN, "gu"), (char) => `\\u{${char.codePointAt(0).toString(16)}}`);

function validLabel(value, noun, max = 80) {
  const label = String(value ?? "").trim();
  if (!label || label.length > max || hasHiddenCharacter(label)) fail(`Give the ${noun} a name of 1 to ${max} characters.`);
  return label;
}

// The DSN the router mounts, or a 422 naming the field. suitePorts: the loopback ports ASAP's
// own services hold; a mount there would hand the router the app's own database.
function mountDsn(input, suitePorts) {
  const engine = String(input?.engine ?? "");
  if (!Object.hasOwn(ENGINES, engine)) fail(`Engine must be one of ${Object.keys(ENGINES).join(", ")}.`);
  const spec = ENGINES[engine];
  if (engine === "sqlite") {
    const file = String(input.file ?? "");
    if (!path.isAbsolute(file) || file.includes("\0")) fail("A SQLite database is an absolute file path.");
    return file;
  }
  const host = hostOf(input.host);
  const port = Number(input.port || spec.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail("Port must be between 1 and 65535.");
  if (LOOPBACK.has(host) && suitePorts.includes(port)) fail(`Port ${port} on this computer belongs to ASAP itself.`);
  const user = String(input.user ?? "");
  const password = String(input.password ?? "");
  const database = String(input.database ?? "");
  if (/[\0\r\n]/.test(user + password + database)) fail("Credentials may not contain control characters.");
  if (engine === "mssql") {
    // The router's mssql parser splits user:pass@host:port/db by hand, with no percent-decoding.
    if (/[@/:]/.test(user) || /[@/]/.test(password) || /[/?#]/.test(database)) fail("For SQL Server, the user may not contain @ / : and the password may not contain @ or /.");
    return `mssql://${user}:${password}@${host}:${port}/${database}`;
  }
  // MongoDB keeps most logins in its "admin" database, not in the one being opened.
  const authSource = String(input.authSource ?? "");
  if (authSource && (engine !== "mongodb" || !/^[A-Za-z0-9_-]{1,63}$/.test(authSource))) fail("The MongoDB login database is a plain database name.");
  const auth = user || password ? `${encodeURIComponent(user)}${password ? `:${encodeURIComponent(password)}` : ""}@` : "";
  return `${spec.scheme}://${auth}${host}:${port}/${encodeURIComponent(database)}${authSource ? `?authSource=${authSource}` : ""}`;
}

// The owner's picks (Systems & data P1), written only when given so an old-shaped record stays
// byte for byte what it was. via is never taken: P1 builds no tunnel, and a far-side address
// dialled from here would reach this computer instead.
const APP_KINDS = new Set(["native", "manual"]);
function ownerPicks(input) {
  const picks = {};
  if (input.systemId !== undefined) {
    // A string only: ["<uuid>"] passes a String() test and would be stored as an array.
    if (typeof input.systemId !== "string" || (input.systemId !== "local" && !MOUNT_ID.test(input.systemId))) fail("A system id is \"local\" or a stored system's id.");
    picks.systemId = input.systemId;
  }
  if (input.app !== undefined) {
    if (!APP_KINDS.has(input.app?.kind)) fail("An app is native or manual.");
    picks.app = { kind: input.app.kind, name: validLabel(input.app.name, "app") };
  }
  return picks;
}

// A validated mount record (what is stored): id (a UUID: the bridge's database routes take
// only UUIDs), engine, the name the owner gave it, and its DSN.
function validMount(input, suitePorts) {
  const id = String(input?.id ?? "");
  if (!MOUNT_ID.test(id)) fail("A database id is a lowercase UUID.");
  const label = validLabel(input?.label, "database");
  const dsn = mountDsn(input, suitePorts);
  const engine = String(input.engine);
  const where = engine === "sqlite" ? {} : { host: String(input.host).trim() };
  return { id, engine, label, dsn, ...where, ...ownerPicks(input) };
}

// Whether the router may accept SQL Server certificates it cannot verify (its process-wide
// DATA_PLANE_TLS_INSECURE; groot ADR 0095). WHY: a stock SQL Server signs its own certificate, so
// every query to one on this computer failed with "Timed out in bb8" (measured 2026-12-11, SQL
// Server 2022, router of CI build 48806405175). Yes only when every attached SQL Server was typed
// as 127.0.0.1, localhost or [::1]; one on another host turns the check back on for all of them.
// Caveat: a mount stored before 0.6.2 has no host and counts as remote until it is attached
// again. On a computer shared with other accounts, a program holding the SQL Server port while
// the server is down receives the login either way: its real certificate is self-signed too.
function trustsLocalSqlServerCertificate(mounts) {
  const sqlServers = mounts.filter((m) => m.engine === "mssql");
  return sqlServers.length > 0 && sqlServers.every((m) => LOOPBACK.has(m.host))
    && !mounts.some((m) => /^rediss:|#/.test(String(m.dsn)));
}

// The app's Settings → Databases sends one connection string; this splits it into the fields
// validMount checks, so both attach paths share one set of rules. Options after "?" are refused
// rather than dropped: a dropped sslmode=require would send the password in clear.
const SCHEMES = Object.freeze({
  postgresql: ["postgres:", "postgresql:"], mysql: ["mysql:", "mariadb:"], mariadb: ["mysql:", "mariadb:"],
  mongodb: ["mongodb:"], mssql: ["mssql:", "sqlserver:"], redis: ["redis:"],
});
const DSN_MAX = 2048;

function fieldsFromDsn(engine, dsn) {
  const text = String(dsn ?? "").trim();
  if (!text || text.length > DSN_MAX) fail(`A connection string is 1 to ${DSN_MAX} characters.`);
  if (engine === "sqlite") return { engine, file: text.replace(/^sqlite:\/\//, "") };
  if (!Object.hasOwn(SCHEMES, engine)) fail(`Engine must be one of ${Object.keys(ENGINES).join(", ")}.`);
  // SQL Server's own form: sqlserver://user:pass@host:1433;database=db
  const normalized = engine === "mssql" ? text.replace(/;database=([^;]*);?$/i, "/$1") : text;
  let url;
  try { url = new URL(normalized); } catch { fail("The connection string is not a URL (scheme://user:password@host:port/database)."); }
  if (!SCHEMES[engine].includes(url.protocol)) fail(`A ${engine} connection string starts with ${SCHEMES[engine].map((s) => `${s}//`).join(" or ")}.`);
  if (url.search || url.hash) fail("Options after ? are not supported on ASAP Local: give host, port, user, password and database only.");
  const decode = (part) => { try { return decodeURIComponent(part); } catch { fail("The connection string has a broken %-escape."); } };
  return { engine, host: url.hostname, port: url.port, user: decode(url.username), password: decode(url.password), database: decode(url.pathname.replace(/^\//, "")) };
}

function loadMounts(file, safeStorage) {
  const read = sealedFiles(safeStorage).read(file);
  if (!read) return [];
  // JSON.parse's message quotes the text near the fault, which holds hosts and passwords.
  let list;
  try { list = JSON.parse(read.text); } catch { throw new Error("mounts.json is not valid JSON; ASAP leaves it as it is."); }
  return Array.isArray(list) ? list : [];
}

// The NANO_MOUNTS text the router child is started with; native/routerChild.mjs builds the same
// text (a test holds the two equal) because no native module loads this CommonJS one.
const routerMountsJson = (mounts) => JSON.stringify(Object.fromEntries(mounts.map((m) => [m.id, { engine: m.engine, dsn: m.dsn, isolation: "tenant_owned" }])));

// Caveat: a margin under each OS's limit for one variable (Linux MAX_ARG_STRLEN 131072 bytes per
// "NAME=value", Windows 32767 characters), not a measurement of the whole environment: macOS has
// no per-variable limit but ARG_MAX (1 MiB) for all of it, so 120 000 is stricter there than needed.
const ROUTER_ENV_MAX = Object.freeze({ win32: 32000, other: 120000 });
function fitsRouterEnv(mounts, platform = process.platform) {
  const text = routerMountsJson(mounts);
  return platform === "win32" ? text.length <= ROUTER_ENV_MAX.win32 : Buffer.byteLength(text) <= ROUTER_ENV_MAX.other;
}

// Returns whether the file is sealed by the OS keychain (false: a 0600 plain file).
function saveMounts(file, mounts, safeStorage) {
  return sealedFiles(safeStorage).write(file, JSON.stringify(mounts));
}

module.exports = { ENGINES, hasHiddenCharacter, showHidden, hostOf, loopbackPortOf, loopbackDatabaseOf, validLabel, mountDsn, validMount, trustsLocalSqlServerCertificate, fieldsFromDsn, loadMounts, saveMounts, routerMountsJson, fitsRouterEnv };
