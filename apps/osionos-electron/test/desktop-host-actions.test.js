// ADR 0109: main's host deps for the files frame's actions (WB5 WB6 WB12 WB13).
const test = require("node:test");
const assert = require("node:assert/strict");
const { hostActionsFor } = require("../desktop-host-actions");

function world({ terminalView = undefined, windowId = 3 } = {}) {
  const copied = [];
  const revealed = [];
  const minted = [];
  const tickets = { mint: (entry) => { minted.push(entry); return "t1"; } };
  const opened = [];
  const view = terminalView === undefined ? { open: (mint) => { opened.push(mint(8)); return true; } } : terminalView;
  const host = hostActionsFor({
    clipboard: { writeText: (t) => copied.push(t) },
    shell: { showItemInFolder: (p) => revealed.push(p) },
    terminalView: view, tickets, windowId: () => windowId,
  });
  return { host, copied, revealed, minted, opened };
}

test("copyText writes the clipboard and reveal shows the item, nothing else", () => {
  const w = world();
  w.host.copyText("/srv/a.md");
  w.host.reveal("/srv/a.md");
  assert.deepEqual(w.copied, ["/srv/a.md"]);
  assert.deepEqual(w.revealed, ["/srv/a.md"]);
});

test("openTerminal mints a ticket for the view main names, with the resolved dir", async () => {
  const w = world();
  assert.equal(await w.host.openTerminal("/srv/notes"), true);
  assert.deepEqual(w.minted, [{ windowId: 3, viewId: 8, cwdReal: "/srv/notes" }]);
  assert.deepEqual(w.opened, ["t1"]);
});

test("openTerminal answers false without a terminal view, or when the view refuses", async () => {
  assert.equal(await world({ terminalView: null }).host.openTerminal("/srv"), false);
  const refused = world({ terminalView: { open: () => false } });
  assert.equal(await refused.host.openTerminal("/srv"), false);
  assert.deepEqual(refused.minted, []);
});

// ADR 0112 LP8: the files op's preview dep is the web tab's mint, forwarded as-is; absent → null.
test("preview forwards the folder and name to main's mint, and is null without one", () => {
  const seen = [];
  const host = hostActionsFor({ preview: (folder, name) => { seen.push([folder, name]); return "asap-preview://p/x.html"; } });
  assert.equal(host.preview("/srv/site", "x.html"), "asap-preview://p/x.html");
  assert.deepEqual(seen, [["/srv/site", "x.html"]]);
  assert.equal(hostActionsFor({}).preview, null);
  assert.equal(hostActionsFor({ preview: "nope" }).preview, null);
});
