import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import desktopPty from "../../desktop-pty.js";

const require = createRequire(import.meta.url);
const { cleanShellEnv, shellCommand } = desktopPty;
const [unpacked, cwd = os.homedir(), moduleAlias] = process.argv.slice(2);
if (!unpacked || path.basename(path.resolve(unpacked)) !== "app.asar.unpacked") {
  throw new Error("Usage: node packaged-terminal.mjs <path/to/app.asar.unpacked> [cwd]");
}

if (process.platform === "darwin" && !moduleAlias) {
  // node-pty rewrites app.asar to app.asar.unpacked for Electron, even if it is already unpacked.
  const temp = mkdtempSync(path.join(os.tmpdir(), "asap-packaged-pty-"));
  const alias = path.join(temp, "resources");
  try {
    symlinkSync(path.resolve(unpacked), alias, "dir");
    // Caveat: a stalled native addon can outlast the in-process timer, so bound the child too.
    execFileSync(process.execPath, [
      "--preserve-symlinks", fileURLToPath(import.meta.url), unpacked, cwd, alias,
    ], { stdio: "inherit", timeout: 25_000, killSignal: "SIGKILL" });
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
} else {
  await checkShell();
}

async function checkShell() {
  const { shell, args } = shellCommand({
    accountShell: os.userInfo().shell,
    envShell: process.env.SHELL,
    comSpec: process.env.ComSpec,
    platform: process.platform,
  });
  const command = process.platform === "win32" ? "echo %ASAP_PTY_REPLY%" : "echo $ASAP_PTY_REPLY";
  const reply = "ASAP_TERMINAL_READY";
  console.log(`Starting ${JSON.stringify([shell, ...args])} and typing ${JSON.stringify(command)}`);
  const nodePty = require(path.resolve(moduleAlias ?? unpacked, "node_modules", "node-pty"));
  const pty = nodePty.spawn(shell, args, {
    name: "xterm-256color",
    cols: 80,
    rows: 24,
    cwd,
    env: cleanShellEnv({ ...process.env, ASAP_PTY_REPLY: reply }),
  });

  let output = "";
  let exited = false;
  try {
    const answer = await new Promise((resolve, reject) => {
      // Caveat: a shell whose startup takes longer than this budget also fails the gate.
      const timer = setTimeout(() => reject(new Error("Timed out waiting for the packaged shell's reply")), 20_000);
      pty.onExit(({ exitCode }) => {
        exited = true;
        clearTimeout(timer);
        reject(new Error(`Packaged shell exited with code ${exitCode} before answering`));
      });
      pty.onData((data) => {
        // Caveat: a burst past this limit can discard a reply buried in earlier output.
        output = (output + data).slice(-16_384);
        const observed = stripVTControlCharacters(output).match(reply)?.[0];
        if (observed) {
          clearTimeout(timer);
          resolve(observed);
        }
      });
      try {
        pty.write(`${command}\r`);
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    });
    // Startup scripts can print private data, so only report the test command's known reply.
    console.log(`PASS shell replied ${JSON.stringify(answer)}`);
  } finally {
    if (!exited) pty.kill();
  }
}
