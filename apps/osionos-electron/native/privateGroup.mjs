// Ruling A in research/rulings/machine-chain-private-group.md. Evidence comes from the
// link alone. A local account lookup would answer for the wrong machine.
export const databases = ["/etc/passwd", "/etc/group", "/etc/nsswitch.conf"];
export const pam = "/etc/security/group.conf";
export const userDirs = ["/etc/userdb", "/run/userdb", "/run/host/userdb", "/usr/local/lib/userdb", "/usr/lib/userdb"];
export const sockets = "/run/systemd/userdb";
const allowed = ["DynamicUser", "Machine", "Multiplexer", "NameServiceSwitch"].map((name) => "io.systemd." + name);
export const fileLimit = 1 << 20;

export function protectedNode(node, kind) {
  return node?.kind === kind && node.uid === 0 && Number.isInteger(node.mode) && !(node.mode & 0o022);
}

function decimal(text) {
  const id = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(id)) throw new Error();
  return id;
}

function rows(text, count) {
  return text.replace(/\n$/, "").split("\n").map((line) => {
    const fields = line.split(":");
    if (fields.length !== count || !fields[0] || /^[+-]/.test(line)) throw new Error();
    fields[2] = decimal(fields[2]);
    if (count === 7) fields[3] = decimal(fields[3]);
    return fields;
  });
}

function account(text, uid) {
  const users = rows(text, 7);
  const own = users.filter((row) => row[2] === uid);
  if (own.length !== 1) return null;
  const [name, , , gid] = own[0];
  // Dynamic users and container mappings can reuse higher ids outside the local files.
  if (!gid || gid >= 61184) return null;
  if (users.some((row) => row !== own[0] && (row[0] === name || row[3] === gid))) return null;
  return { gid, name };
}

function soleMember(text, { gid, name }) {
  const matches = rows(text, 4).filter((row) => row[2] === gid || row[0] === name);
  return matches.length === 1 && matches[0][2] === gid && matches[0][0] === name &&
    ["", name].includes(matches[0][3]);
}

export function sources(text) {
  const found = new Set();
  let systemd = false;
  for (const raw of text.split("\n")) {
    const line = raw.split("#", 1)[0].trim();
    if (line.endsWith("\\")) return null;
    const match = /^(passwd|group|initgroups)\b/i.exec(line);
    if (!match) continue;
    const key = match[1];
    const rest = line.slice(key.length).trim();
    if (key !== key.toLowerCase() || found.has(key) || !rest.startsWith(":")) return null;
    found.add(key);
    const tokens = rest.slice(1).trim().split(/\s+/);
    if (!tokens.includes("files") || tokens.some((item) => !["files", "systemd"].includes(item))) return null;
    systemd ||= tokens.includes("systemd");
  }
  return found.has("passwd") && found.has("group") ? { systemd } : null;
}

function emptyOfUsers(listings) {
  return [...userDirs, sockets].every((path) => {
    const page = listings[path];
    if (page === null) return path !== sockets;
    return page.skipped === 0 && page.truncated === false &&
      page.entries.every(({ name }) => path === sockets && allowed.includes(name));
  });
}

function contents(file) {
  if (!protectedNode(file.node, "file") || file.bytes.length > fileLimit) throw new Error();
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(file.bytes);
  if (/[\0\r\uFEFF]/.test(text)) throw new Error();
  return text;
}

// Keep the step separate so the diagnostic never needs a parser exception or a record.
export function evaluate(evidence) {
  let step = 1;
  const fail = () => ({ group: null, step });
  try {
    const { uid, gid, nodes, files, listings } = evidence;
    if (!Number.isInteger(uid) || uid <= 0) return fail();
    step = 2;
    if (!["/", "/etc"].every((path) => protectedNode(nodes[path], "dir"))) return fail();
    const [passwd, groups, nss] = databases.map((path) => contents(files[path]));
    step = 3;
    const group = account(passwd, uid);
    if (!group) return fail();
    step = 4;
    if (!soleMember(groups, group)) return fail();
    step = 5;
    const config = sources(nss);
    if (!config) return fail();
    step = 6;
    if (config.systemd && !emptyOfUsers(listings)) return fail();
    step = 7;
    if (files[pam] !== null && contents(files[pam]).split("\n").some((line) => !/^\s*(#.*)?$/.test(line))) return fail();
    step = 8;
    return gid === group.gid ? { group } : fail();
  } catch {
    return fail();
  }
}

export const privateGroup = (evidence) => evaluate(evidence).group;
