// The machines the machines smoke adds, as private sshds in the app's own network namespace on one
// port P, each on its own loopback address with its own host key (test/support/sshd-fixture.js):
//   R  127.0.0.1 — authorized; serves the fixture folder.     dead 127.0.0.2 — nothing listens.
//   W  127.0.0.3 — another machine, DEBUG1 log to a file.      R2 127.0.0.4 — authorized, another key.
//   N  127.0.0.5 — the client key is not authorized (needs-key).
//   V  127.0.0.6 — authorized with a browse-only key (internal-sftp -R): a folder of it is read-only (MW37).
// One client key reaches R, R2 and W: it sits at the container user's default identity
// (~/.ssh/id_ed25519 of the passwd home), because the app passes no IdentityFile (argv as ruled).
// W lists that key too, so a login the app should never attempt would show in its log as Accepted.
// R2 exists because the desktop refuses a second machine whose host key is already pinned (409
// system_exists): the roaming machine's good route cannot be R itself.
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const { startSshd } = require("../support/sshd-fixture.js");

// ssh expands ~ from the passwd entry, not from $HOME (the entry script sets HOME=/tmp/home).
export const PASSWD_HOME = userInfo().homedir;
export const FOLDER = "Projects";
export const UNICODE_NAME = "Résumé — naïve ✓.txt";
export const TEXT_NAME = "notes.txt";
export const TEXT_BODY = "Hello from machine R.\nSecond line.\n";
// A save keeps the file's mode, so the text file starts with one a fresh file would not get.
export const TEXT_MODE = 0o640;
// Group-writable: a save below it must be refused with the shared-path line (MW5).
export const SHARED_DIR = "shared";
export const SHARED_DOC = "doc.txt";
export const SHARED_BODY = "Under a folder others can change.\n";
// A machine HTML page with its relative assets (BF31–BF43), and a file beside its folder that the
// page's token must not reach (its root is the page's own folder).
export const SITE_DIR = "site";
export const SITE_PAGE = "index.html";
export const SITE_PARENT_FILE = "beside-site.txt";
const SITE = {
  [SITE_PAGE]: '<!doctype html><html><head><title>machine page</title><link rel="stylesheet" href="css/a.css"><script src="js/a.js"></script></head><body><p id="p">styled</p><img id="i" src="img/dot.png" alt="dot"></body></html>\n',
  "css/a.css": "#p { color: rgb(1, 2, 3); }\n",
  "js/a.js": 'document.documentElement.dataset.js = "ran";\n',
};
const DOT_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";

function writeSite(root) {
  for (const sub of ["css", "js", "img"]) mkdirSync(join(root, SITE_DIR, sub), { recursive: true });
  for (const [rel, body] of Object.entries(SITE)) writeFileSync(join(root, SITE_DIR, rel), body);
  writeFileSync(join(root, SITE_DIR, "img", "dot.png"), Buffer.from(DOT_PNG, "base64"));
  writeFileSync(join(root, SITE_PARENT_FILE), "beside the page's folder\n");
}

function writeFolder() {
  const root = join(PASSWD_HOME, FOLDER);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "deep", "inner"), { recursive: true });
  mkdirSync(join(PASSWD_HOME, "Outside"), { recursive: true });
  writeFileSync(join(root, TEXT_NAME), TEXT_BODY);
  chmodSync(join(root, TEXT_NAME), TEXT_MODE);
  mkdirSync(join(root, SHARED_DIR));
  chmodSync(join(root, SHARED_DIR), 0o775);
  writeFileSync(join(root, SHARED_DIR, SHARED_DOC), SHARED_BODY);
  writeFileSync(join(root, UNICODE_NAME), "unicode\n");
  writeFileSync(join(root, "deep", "inner", "leaf.txt"), "leaf\n");
  writeFileSync(join(PASSWD_HOME, "Outside", "secret.txt"), "outside the folder\n");
  symlinkSync(join(PASSWD_HOME, "Outside"), join(root, "escape"));
  writeSite(root);
  return root;
}

function installIdentity(clientKey) {
  const ssh = join(PASSWD_HOME, ".ssh");
  mkdirSync(ssh, { recursive: true, mode: 0o700 });
  chmodSync(ssh, 0o700);
  copyFileSync(clientKey, join(ssh, "id_ed25519"));
  copyFileSync(`${clientKey}.pub`, join(ssh, "id_ed25519.pub"));
  chmodSync(join(ssh, "id_ed25519"), 0o600);
}

// sshd reads AuthorizedKeysFile on every connection, so rewriting it after start takes effect.
const authorize = (sshd, pubKey) => writeFileSync(join(sshd.dir, "authorized_keys"), pubKey, { mode: 0o600 });

export async function startMachines(logFile) {
  const r = await startSshd({ address: "127.0.0.1" });
  const port = r.port;
  installIdentity(r.clientKey);
  const pub = readFileSync(`${r.clientKey}.pub`, "utf8");
  const r2 = await startSshd({ address: "127.0.0.4", port });
  authorize(r2, pub);
  const n = await startSshd({ address: "127.0.0.5", port, authorize: false });
  const v = await startSshd({ address: "127.0.0.6", port });
  authorize(v, `restrict,command="internal-sftp -R" ${pub}`);
  const root = writeFolder();
  let w = null;
  return {
    port, root,
    addresses: { r: "127.0.0.1", dead: "127.0.0.2", w: "127.0.0.3", r2: "127.0.0.4", n: "127.0.0.5", viewer: "127.0.0.6" },
    // W starts late: the roaming machine is added while W is silent, so the scan pins R2's key.
    async startW() {
      w = await startSshd({ address: "127.0.0.3", port, logFile });
      authorize(w, pub);
    },
    async stop() { for (const sshd of [r, r2, n, v, w]) await sshd?.stop(); },
  };
}
