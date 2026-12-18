// The X-Resource (XRes) query a program tab uses to cross-check a window's _NET_WM_PID (devil
// ruling S9 LP3): the X server names the pid of the local client that owns a window id, from the
// socket's peer credentials, so a program cannot claim another one's pid by writing a property.
// XRes ≥ 1.2 is needed for QueryClientIds; with none, the caller keeps _NET_WM_PID alone (QC3),
// and a window that writes no _NET_WM_PID cannot be owned at all.
//
// LP13: the server reports pids in its own pid namespace. Before trusting any, each connection
// asks once about a window it made itself: unless the server names process.pid, every answer on
// that connection is null, as with no XRes. Without that check, ASAP in a container sharing the
// host's X socket would read a host pid that happens to equal its launched child's pid as proof.
//
// Caveat: the check proves main's pid is the same number on both sides, not that the namespaces
// are one; two namespaces where main's pid coincides and the launched child's also does would
// pass. A server in another namespace that names main another pid, or none, fails it.
//
// Caveat: the server answers for the client whose id range holds the window id, not for the
// window itself, so an id no live window has still names whichever client owns that range. The
// caller only asks about windows it saw mapped. A client on a network socket, or one the server
// could not read credentials for, names no pid: that is "no answer" (null), which refuses only a
// window that names no _NET_WM_PID of its own.

const XRES_VERSION = [1, 2];
const QUERY_VERSION = 0;
const QUERY_CLIENT_IDS = 4;
const PID_MASK = 2;

const u32s = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeUInt32LE(v >>> 0, 4 * i)); return b; };

// QueryClientIds for one client spec: the window id (its client bits name the client) and the
// pid mask.
export function clientIdsRequest(window) {
  return u32s(1, window, PID_MASK);
}

// The first pid value in a QueryClientIds reply, or null. Values start after the 32-byte reply
// head; each is client, mask, byte length, then that many bytes.
export function clientIdsPid(reply) {
  if (reply.length < 32) return null;
  let at = 32;
  for (let left = reply.readUInt32LE(8); left > 0 && at + 12 <= reply.length; left -= 1) {
    const mask = reply.readUInt32LE(at + 4);
    const length = reply.readUInt32LE(at + 8);
    if (mask & PID_MASK && length >= 4 && at + 16 <= reply.length) return reply.readUInt32LE(at + 12);
    at += 12 + length;
  }
  return null;
}

const ownPid = async (x11, major) => {
  const own = await x11.createWindow({ parent: x11.root, x: 0, y: 0, width: 1, height: 1 });
  try {
    return clientIdsPid(await x11.request(major, QUERY_CLIENT_IDS, clientIdsRequest(own)));
  } finally {
    await x11.destroyWindow(own).catch(() => {});
  }
};

// One version exchange and one own-pid check per connection: the major opcode when the server
// has XRes ≥ 1.2 and names this process for main's own window, else 0.
const majors = new WeakMap();
function xresMajor(x11) {
  if (!majors.has(x11)) {
    majors.set(x11, Promise.resolve()
      .then(() => x11.queryExtension("X-Resource"))
      .then(async ({ present, major }) => {
        if (!present) return 0;
        const r = await x11.request(major, QUERY_VERSION, Buffer.from([...XRES_VERSION, 0, 0]));
        const [serverMajor, serverMinor] = [r.readUInt16LE(8), r.readUInt16LE(10)];
        if (!(serverMajor > 1 || (serverMajor === 1 && serverMinor >= 2))) return 0;
        return (await ownPid(x11, major)) === process.pid ? major : 0;
      })
      .catch(() => 0));
  }
  return majors.get(x11);
}

// The pid the X server holds for the client that owns `window`, or null when it has no XRes ≥ 1.2,
// its pids are not main's, it has no pid for that client, or the request fails.
export async function windowClientPid(x11, window) {
  const major = await xresMajor(x11);
  if (!major) return null;
  try {
    return clientIdsPid(await x11.request(major, QUERY_CLIENT_IDS, clientIdsRequest(window)));
  } catch {
    return null;
  }
}
