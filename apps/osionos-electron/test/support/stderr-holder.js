"use strict";
// Stands in for an ssh whose owner `Match exec` backgrounded a process that keeps ssh's stderr
// open (machines-ssh MS40): the grandchild inherits fd 2 and outlives this process, so 'close'
// never fires. Both give up after 30 s so a failed test leaves nothing running for long.
const { spawn } = require("node:child_process");
const fs = require("node:fs");

const pidPath = process.argv[2];
const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: ["ignore", "ignore", "inherit"], detached: true });
grandchild.unref();
// Renamed into place so the test never reads a half-written pid.
fs.writeFileSync(`${pidPath}.tmp`, String(grandchild.pid));
fs.renameSync(`${pidPath}.tmp`, pidPath);
setTimeout(() => {}, 30000);
