// Databases the owner attaches to ASAP Local (groot ADR 0091 L19/L20). The router dials only the
// mounts written here: no HTTP adapter, never the suite's own loopback ports. Credentials are
// sealed with Electron safeStorage (the OS keychain) when it is available; otherwise a 0600 file,
// and the caller warns the owner. They reach the router child's env alone.
const { readFileSync, writeFileSync, mkdirSync } = require("node:fs");
const path = require("node:path");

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
const SEALED = "safeStorage:v1:";

function fail(message) { throw Object.assign(new Error(message), { status: 422 }); }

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
  const typed = String(input.host ?? "").trim();
  const host = typed.includes(":") && !typed.startsWith("[") ? `[${typed}]` : typed;
  if (!HOST.test(host)) fail("Host must be a host name or an IP address.");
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
  const auth = user || password ? `${encodeURIComponent(user)}${password ? `:${encodeURIComponent(password)}` : ""}@` : "";
  return `${spec.scheme}://${auth}${host}:${port}/${encodeURIComponent(database)}`;
}

// A validated mount record (what is stored): id (a UUID: the bridge's database routes take
// only UUIDs), engine, the name the owner gave it, and its DSN.
function validMount(input, suitePorts) {
  const id = String(input?.id ?? "");
  if (!MOUNT_ID.test(id)) fail("A database id is a lowercase UUID.");
  const label = String(input?.label ?? "").trim();
  if (!label || label.length > 80 || /[\0-\x1f]/.test(label)) fail("Give the database a name of 1 to 80 characters.");
  return { id, engine: String(input.engine), label, dsn: mountDsn(input, suitePorts) };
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

// safeStorage is Electron's (main process). "basic_text" on Linux is not a keychain: plain file then.
function sealer(safeStorage) {
  const usable = Boolean(safeStorage?.isEncryptionAvailable?.()) && safeStorage.getSelectedStorageBackend?.() !== "basic_text";
  return {
    sealed: usable,
    seal: (text) => (usable ? SEALED + safeStorage.encryptString(text).toString("base64") : text),
    open: (text) => (text.startsWith(SEALED) ? safeStorage.decryptString(Buffer.from(text.slice(SEALED.length), "base64")) : text),
  };
}

function loadMounts(file, safeStorage) {
  let raw;
  try { raw = readFileSync(file, "utf8"); } catch { return []; }
  const list = JSON.parse(sealer(safeStorage).open(raw));
  return Array.isArray(list) ? list : [];
}

// Returns whether the file is sealed by the OS keychain (false: a 0600 plain file).
function saveMounts(file, mounts, safeStorage) {
  const s = sealer(safeStorage);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, s.seal(JSON.stringify(mounts)), { mode: 0o600 });
  return s.sealed;
}

module.exports = { ENGINES, mountDsn, validMount, fieldsFromDsn, loadMounts, saveMounts };
