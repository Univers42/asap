// The record a copy or cut keeps while it runs, so the next start can clean up after a crash (groot
// ruling machines-writes MW29). Each line is sealed with a key only this app's files hold; recovery
// removes a temp only when the line is sealed, the temp is still named in our grammar and lstat says
// we own it. A cut caught deleting is never redone: both copies stay and the user is told.
// Caveat: the seal stops a forged line written by another user or a page, not by a program running
// as this same user — it can read the 0600 key. Such a program can delete those files itself anyway,
// so the journal gives it nothing more than it already has.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isOurTemp } from "./remoteNames.mjs";

const sealOf = (key, text) => createHmac("sha256", key).update(text).digest();

async function keyOf(file) {
  const keyFile = `${file}.key`;
  try {
    return await readFile(keyFile);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const key = randomBytes(32);
  await writeFile(keyFile, key, { mode: 0o600, flag: "wx" });
  return key;
}

async function append(file, line) {
  const handle = await open(file, "a", 0o600);
  try {
    await handle.write(`${line}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

function sealedLines(text, key) {
  const lines = [];
  for (const raw of text.split("\n")) {
    if (raw === "") continue;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const { seal, ...rest } = parsed ?? {};
    if (typeof seal !== "string" || !/^[0-9a-f]{64}$/.test(seal)) continue;
    if (!timingSafeEqual(Buffer.from(seal, "hex"), sealOf(key, JSON.stringify(rest)))) continue;
    if (rest.uid === process.getuid?.()) lines.push(rest);
  }
  return lines;
}

async function removeIfOurs(temp) {
  if (typeof temp !== "string" || !path.isAbsolute(temp) || !isOurTemp(path.basename(temp))) return 0;
  const info = await lstat(temp).catch(() => null);
  if (!info || info.isSymbolicLink() || info.uid !== process.getuid?.()) return 0;
  await rm(temp, { recursive: true, force: true });
  return 1;
}

/** The journal at `file` (its folder is made 0700): `record(entry)` and `recover()`. */
export async function openJournal({ file }) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const key = await keyOf(file);
  return {
    async record(entry) {
      const rest = { ...entry, uid: process.getuid?.() };
      await append(file, JSON.stringify({ ...rest, seal: sealOf(key, JSON.stringify(rest)).toString("hex") }));
    },
    /** Cleans what a crash left and empties the journal: `{removed, bothKept}`. */
    async recover() {
      const text = await readFile(file, "utf8").catch((error) => (error?.code === "ENOENT" ? "" : Promise.reject(error)));
      const last = new Map();
      for (const line of sealedLines(text, key)) last.set(line.id, line);
      const report = { removed: 0, bothKept: 0 };
      for (const line of last.values()) {
        // A machine's temp is a path on that machine; the same path here is someone else's file.
        // Caveat: machine temps are never removed (MW29's ready-link recovery is not built), so an
        // interrupted paste leaves its `.osionos-<hex>.part` file on the machine until removed by hand.
        if (line.phase === "writing" && !line.machine) report.removed += await removeIfOurs(line.temp);
        if (line.phase === "deleting") report.bothKept += 1;
      }
      await writeFile(file, "", { mode: 0o600 });
      return report;
    },
  };
}
