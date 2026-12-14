"use strict";
// A stand-in for the ssh child with the parts the machine link touches: three pipes, pid, kill,
// and the exit/close events in Node's order. `script(child, call)` decides how it behaves; the
// helpers below cover the outcomes real ssh was probed to give (see sshd-fixture.js).
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { serveFake } = require("./fake-sftp-server.js");

let nextPid = 4_000_000;

function createChild() {
  const child = new EventEmitter();
  nextPid += 1;
  Object.assign(child, {
    pid: nextPid, exitCode: null, signalCode: null, signals: [],
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  child.exit = (code, signal = null) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.exitCode = code;
    child.signalCode = signal;
    child.emit("exit", code, signal);
    child.stdout.end();
    // A grandchild that still holds stderr keeps 'close' from ever firing (MS40).
    if (child.holdsStderr) return;
    child.stderr.end();
    setImmediate(() => child.emit("close", code, signal));
  };
  child.kill = (signal = "SIGTERM") => { child.signals.push(signal); child.exit(null, signal); return true; };
  return child;
}

/** `spawn` that records every call and hands each new child to `script(child, index, args)`. */
function createFakeSpawn(script) {
  const calls = [];
  const spawn = (command, args, options) => {
    const child = createChild();
    calls.push({ command, args, options, child });
    script(child, calls.length - 1, args);
    return child;
  };
  return { spawn, calls, children: () => calls.map((call) => call.child) };
}

// Ready SFTP: answers like sftp-server and exits 0 when its stdin ends, as ssh does. `tree` replaces
// the fake server's default one.
const serveSftp = (handlers, tree) => (child) => {
  serveFake({ toClient: child.stdout, fromClient: child.stdin, handlers, tree });
  child.stdin.on("end", () => child.exit(0));
};
// Prints `text` on stderr and exits 255, the way ssh reports a refused dial.
const failWith = (text) => (child) => setImmediate(() => { child.stderr.write(text); child.exit(255); });
// Never answers: a route that drops packets or a server stalled after its banner.
const stall = () => () => {};
// One script per route, picked by the host the ruled argv dials (`-- <host> sftp`).
const byHost = (scripts) => (child, index, args) => scripts[args[args.length - 2]](child, index, args);

module.exports = { createFakeSpawn, serveSftp, failWith, stall, byHost };
