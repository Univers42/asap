"use strict";
// Loopback servers that make real ssh fail in ways the sshd fixture cannot: a server that answers
// its version and then a pre-kex SSH_MSG_DISCONNECT with a reason it chose (the only text an
// unpinned server can put into ssh's stderr), and a proxy in front of the fixture that closes or
// resets the connection after a byte budget. Loopback only; each closes its sockets on close().
const net = require("node:net");

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const sshString = (text) => { const b = Buffer.from(text); return Buffer.concat([u32(b.length), b]); };

// RFC 4253 §11.1, unencrypted (before kex): reason code 2 (protocol error), the text, no language.
function disconnectPacket(reason) {
  const payload = Buffer.concat([Buffer.from([1]), u32(2), sshString(reason), sshString("")]);
  let pad = 8 - ((5 + payload.length) % 8);
  if (pad < 4) pad += 8;
  return Buffer.concat([u32(1 + payload.length + pad), Buffer.from([pad]), payload, Buffer.alloc(pad)]);
}

function listen(server, sockets) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    port: server.address().port,
    close: () => new Promise((done) => { for (const socket of sockets) socket.destroy(); server.close(() => done()); }),
  })));
}

/** A server that sends its version, then on the client's first bytes a disconnect with `reason`. */
function disconnectServer(reason) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.write("SSH-2.0-OpenSSH_9.6\r\n");
    socket.once("data", () => { socket.write(disconnectPacket(reason)); setTimeout(() => socket.end(), 100); });
  });
  return listen(server, sockets);
}

/**
 * A proxy to `port` that passes `serverBytes` of the server's bytes, or `clientBytes` of the
 * client's, and then ends (`mode: "end"`) or resets (`mode: "reset"`) the client's connection.
 */
function cuttingProxy(port, { serverBytes = Infinity, clientBytes = Infinity, mode = "end" }) {
  const sockets = new Set();
  const server = net.createServer((client) => {
    const upstream = net.connect(port, "127.0.0.1");
    for (const socket of [client, upstream]) { sockets.add(socket); socket.on("error", () => {}); }
    const cut = () => { if (mode === "reset") client.resetAndDestroy(); else client.end(); upstream.destroy(); };
    let fromServer = 0;
    let fromClient = 0;
    upstream.on("data", (data) => {
      if (fromServer >= serverBytes) return;
      const part = data.subarray(0, serverBytes - fromServer);
      fromServer += part.length;
      client.write(part);
      if (fromServer >= serverBytes) setTimeout(cut, 50);
    });
    client.on("data", (data) => {
      fromClient += data.length;
      if (fromClient > clientBytes) cut();
      else upstream.write(data);
    });
  });
  return listen(server, sockets);
}

module.exports = { disconnectServer, cuttingProxy };
