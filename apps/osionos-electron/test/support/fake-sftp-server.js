"use strict";
// A scripted SFTP v3 server over two PassThrough streams, so the client's hostile-server caps can be
// driven one malformed frame at a time without a process. Default handlers answer from a small
// in-memory tree the way OpenSSH's sftp-server does (opendir on a file answers NO_SUCH_FILE, open on
// a directory succeeds); a test overrides one handler to misbehave.
const { PassThrough } = require("node:stream");

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const str = (v) => { const b = Buffer.isBuffer(v) ? v : Buffer.from(v, "utf8"); return Buffer.concat([u32(b.length), b]); };
const packet = (type, ...parts) => {
  const body = Buffer.concat([Buffer.from([type]), ...parts]);
  return Buffer.concat([u32(body.length), body]);
};
const MODE = { dir: 0o040755, file: 0o100644, symlink: 0o120777 };
const attrs = ({ size = 0, kind = "file", mtime = 1_700_000_000 } = {}) =>
  Buffer.concat([u32(0x1 | 0x4 | 0x8), u64(size), u32(MODE[kind]), u32(mtime), u32(mtime)]);

const reply = {
  version: (ext = []) => packet(2, u32(3), ...ext.flatMap(([k, v]) => [str(k), str(v)])),
  status: (id, code) => packet(101, u32(id), u32(code), str(""), str("")),
  handle: (id, h) => packet(102, u32(id), str(h)),
  data: (id, bytes) => packet(103, u32(id), str(bytes)),
  name: (id, entries) => packet(104, u32(id), u32(entries.length),
    ...entries.flatMap((e) => [str(e.name), str(e.longname ?? ""), attrs(e)])),
  attrs: (id, a) => packet(105, u32(id), attrs(a)),
};
const TYPE = {
  1: "init", 3: "open", 4: "close", 5: "read", 6: "write", 7: "lstat", 8: "fstat", 9: "setstat", 10: "fsetstat",
  11: "opendir", 12: "readdir", 13: "remove", 14: "mkdir", 15: "rmdir", 16: "realpath", 17: "stat", 18: "rename", 20: "symlink",
};

const field = (buf) => {
  const length = buf.readUInt32BE(0);
  return [buf.subarray(4, 4 + length), buf.subarray(4 + length)];
};

// An EXTENDED request is named by its extension (`posix-rename@openssh.com` reads as op
// "posix-rename"), and its first argument is the one after the name.
function parseRequest(pkt) {
  const type = pkt[0];
  if (type === 1) return { type, op: "init", version: pkt.readUInt32BE(1) };
  const id = pkt.readUInt32BE(1);
  let [arg, rest] = field(pkt.subarray(5));
  let op = TYPE[type] ?? `unknown-${type}`;
  if (type === 200) {
    op = arg.toString("utf8").replace(/@openssh\.com$/, "");
    [arg, rest] = rest.length >= 4 ? field(rest) : [Buffer.alloc(0), rest];
  }
  return { type, op, id, arg, text: arg.toString("utf8"), rest };
}

function treeHandlers(tree) {
  const children = (dir) => Object.keys(tree).filter((p) => p !== dir && p.slice(0, p.lastIndexOf("/") || 1) === dir)
    .map((p) => ({ name: p.slice(p.lastIndexOf("/") + 1), ...tree[p], size: tree[p].data?.length ?? 0 }));
  const served = new Set();
  const statOf = (req, send) => {
    const node = tree[req.text];
    send(node ? reply.attrs(req.id, { kind: node.kind, size: node.data?.length ?? 0 }) : reply.status(req.id, 2));
  };
  return {
    init: (req, send) => send(reply.version([["limits@openssh.com", "1"]])),
    realpath: (req, send) => send(reply.name(req.id, [{ name: req.text === "." ? "/r" : req.text, kind: "dir" }])),
    stat: statOf,
    lstat: statOf,
    fstat: (req, send) => statOf({ id: req.id, text: req.text.slice(1) }, send),
    opendir: (req, send) => send(tree[req.text]?.kind === "dir" ? reply.handle(req.id, `D${req.text}`) : reply.status(req.id, 2)),
    readdir: (req, send) => {
      const dir = req.text.slice(1);
      if (served.has(dir)) return send(reply.status(req.id, 1));
      served.add(dir);
      return send(reply.name(req.id, [{ name: ".", kind: "dir" }, { name: "..", kind: "dir" }, ...children(dir)]));
    },
    open: (req, send) => send(tree[req.text] ? reply.handle(req.id, `F${req.text}`) : reply.status(req.id, 2)),
    read: (req, send) => {
      const node = tree[req.text.slice(1)];
      const offset = Number(req.rest.readBigUInt64BE(0));
      const length = req.rest.readUInt32BE(8);
      if (!node?.data) return send(reply.status(req.id, 4));
      if (offset >= node.data.length) return send(reply.status(req.id, 1));
      return send(reply.data(req.id, node.data.subarray(offset, offset + length)));
    },
    close: (req, send) => send(reply.status(req.id, 0)),
  };
}

const DEFAULT_TREE = {
  "/r": { kind: "dir" },
  "/r/a.txt": { kind: "file", data: Buffer.from("hello over sftp") },
  "/r/sub": { kind: "dir" },
};

/** Answer the requests written to `fromClient` on `toClient`; returns the request log and `send`. */
function serveFake({ toClient, fromClient, handlers = {}, tree = DEFAULT_TREE }) {
  const requests = [];
  const all = { ...treeHandlers(tree), ...handlers };
  const send = (buf) => { if (!toClient.destroyed && !toClient.writableEnded) toClient.write(buf); };
  let held = Buffer.alloc(0);
  fromClient.on("data", (chunk) => {
    held = Buffer.concat([held, chunk]);
    while (held.length >= 4 && held.length >= 4 + held.readUInt32BE(0)) {
      const req = parseRequest(held.subarray(4, 4 + held.readUInt32BE(0)));
      held = held.subarray(4 + held.readUInt32BE(0));
      requests.push(req);
      all[req.op]?.(req, send, toClient);
    }
  });
  return { requests, send };
}

/** Streams wired to a client: `toClient` is the server's stdout, `fromClient` its stdin. */
function startFake(createSftpClient, { handlers, tree, limits } = {}) {
  const toClient = new PassThrough();
  const fromClient = new PassThrough();
  const fatals = [];
  const { requests, send } = serveFake({ toClient, fromClient, handlers, tree });
  const client = createSftpClient({ input: toClient, output: fromClient, onFatal: (r) => fatals.push(r), limits });
  return { client, fatals, requests, send, toClient, fromClient };
}

/** Cuts a byte stream into SFTP frames (length included) and hands each one to `onFrame`. */
function framesOf(stream, onFrame) {
  let held = Buffer.alloc(0);
  stream.on("data", (chunk) => {
    held = Buffer.concat([held, chunk]);
    while (held.length >= 4 && held.length >= 4 + held.readUInt32BE(0)) {
      const size = 4 + held.readUInt32BE(0);
      onFrame(held.subarray(0, size));
      held = held.subarray(size);
    }
  });
}

// Debian/Ubuntu, macOS, Fedora/RHEL: OpenSSH's sftp-server is not on PATH anywhere.
const SFTP_CANDIDATES = ["/usr/lib/openssh/sftp-server", "/usr/libexec/sftp-server", "/usr/libexec/openssh/sftp-server"];
const SFTP_SERVER = SFTP_CANDIDATES.find((file) => require("node:fs").existsSync(file)) ?? SFTP_CANDIDATES[0];
const sftpServerSkipReason = () => (require("node:fs").existsSync(SFTP_SERVER) ? null : `no OpenSSH sftp-server at ${SFTP_CANDIDATES.join(", ")}`);

/**
 * The client against OpenSSH's own sftp-server (a child on stdio, its cwd in TMPDIR, nothing but
 * loopback pipes), through a proxy a test can bend: `onRequest(req)` returns nothing to forward,
 * `{ answer }` to answer itself, `{ answer, forward: true }` to forward and swap the server's reply,
 * or `{ replace }` to forward other bytes; `onReply(frame, req)` may return a replacement frame.
 * `readOnly` starts it with -R, as an `internal-sftp -R` key would.
 */
function startProxied(createSftpClient, { cwd, allow, readOnly = false, onRequest = () => undefined, onReply = () => undefined, limits } = {}) {
  const { spawn } = require("node:child_process");
  const args = [...(allow ? ["-p", allow] : []), ...(readOnly ? ["-R"] : [])];
  const child = spawn(SFTP_SERVER, args, { cwd, env: { PATH: "/usr/bin:/bin", HOME: cwd }, stdio: ["pipe", "pipe", "ignore"] });
  const toClient = new PassThrough();
  const fromClient = new PassThrough();
  const requests = [];
  const asked = new Map();
  const swaps = new Map();
  framesOf(fromClient, (frame) => {
    const req = parseRequest(frame.subarray(4));
    requests.push(req);
    asked.set(req.id ?? "init", req);
    const plan = onRequest(req) ?? {};
    if (plan.answer && !plan.forward) return toClient.write(plan.answer);
    if (plan.answer) swaps.set(req.id, plan.answer);
    return child.stdin.write(plan.replace ?? frame);
  });
  framesOf(child.stdout, (frame) => {
    const id = frame[4] === 2 ? "init" : frame.readUInt32BE(5);
    const req = asked.get(id);
    asked.delete(id);
    const swap = swaps.get(id);
    swaps.delete(id);
    toClient.write(swap ?? onReply(frame, req) ?? frame);
  });
  child.stdout.once("end", () => toClient.end());
  child.stdin.on("error", () => {});
  const fatals = [];
  const client = createSftpClient({ input: toClient, output: fromClient, onFatal: (r) => fatals.push(r), limits });
  const stop = () => { client.close(); child.kill("SIGKILL"); };
  return { client, child, fatals, requests, stop };
}

module.exports = {
  startFake, serveFake, startProxied, sftpServerSkipReason, reply, packet, u32, u64, str, attrs, parseRequest, DEFAULT_TREE,
};
