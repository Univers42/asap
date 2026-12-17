"use strict";
// The page menu wired into the web tabs (devil ruling 2026-12-17): a link it offers opens only
// through main's own grant and never joins the owner's network (WM1, WM3); the one download the
// partition admits is a save the owner chose in the menu, once, for that view (WM6).
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { fakeEvent } = require("./support/fake-browser");
const { world } = require("./support/browser-world");

const LINK = "https://other.example/doc.pdf";

async function menuWorld() {
  const resolved = [];
  const built = [];
  const ui = {
    Menu: { buildFromTemplate: (template) => { built.push(template); return { once: () => {}, popup: () => {} }; } },
    clipboard: { writeText: () => {} },
    dialog: { showSaveDialog: async () => ({ canceled: true }) },
  };
  const w = world({ ui, resolveHost: async (host) => { resolved.push(host); return { endpoints: [{ address: "93.184.216.34" }] }; } });
  await w.tabs.open("t1", "example.com");
  const wc = w.made[0].webContents;
  wc.downloads = [];
  wc.downloadURL = (url) => wc.downloads.push(url);
  const rightClick = async (params) => {
    const before = built.length;
    wc.emit("context-menu", {}, { mediaType: "none", ...params });
    for (let i = 0; i < 100 && built.length === before; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    return built.at(-1);
  };
  const click = (template, label) => template.find((item) => item.label === label).click();
  const offers = () => w.win.webContents.sent.filter((m) => m.channel === "browser:menu-open").map((m) => m.payload);
  return { w, wc, resolved, rightClick, click, offers };
}

const downloadItem = (url, name = "doc.pdf") => {
  const item = { dialog: null, getURLChain: () => [url, "https://cdn.example/final.pdf"], getFilename: () => name };
  item.setSaveDialogOptions = (options) => { item.dialog = options; };
  return item;
};

describe("the page menu's Open Link in New Tab (WM1, WM3)", () => {
  it("opens the offered link once in a new tab, and its host never joins the owner's network", async () => {
    const m = await menuWorld();
    m.click(await m.rightClick({ linkURL: LINK }), "Open Link in New Tab");
    assert.deepEqual(m.offers(), [{ fromTabId: "t1", url: LINK }]);
    assert.deepEqual(await m.w.tabs.openLink("t2", "t1", LINK), { ok: true, url: LINK });
    assert.deepEqual(m.w.made[1].webContents.loads, [LINK]);
    assert.deepEqual(m.resolved, ["example.com"], "only the owner's own open was admitted");
    assert.equal((await m.w.tabs.openLink("t3", "t1", LINK)).ok, false, "a replay is refused");
  });

  it("refuses a link main never offered, and one offered by another tab", async () => {
    const m = await menuWorld();
    assert.equal((await m.w.tabs.openLink("t2", "t1", "https://evil.example/")).ok, false);
    m.click(await m.rightClick({ linkURL: LINK }), "Open Link in New Tab");
    assert.equal((await m.w.tabs.openLink("t2", "t9", LINK)).ok, false);
    assert.equal(m.w.made.length, 1);
  });
});

describe("the page menu's saves (WM6, amending BD15)", () => {
  it("admits the save the owner chose, once, asking where with a bare file name", async () => {
    const m = await menuWorld();
    m.click(await m.rightClick({ linkURL: LINK }), "Save Link As…");
    assert.deepEqual(m.wc.downloads, [LINK]);
    const item = downloadItem(LINK, "../../.bashrc");
    const event = fakeEvent();
    m.w.ses.events["will-download"](event, item, m.wc);
    assert.equal(event.prevented, false);
    assert.deepEqual(item.dialog, { defaultPath: "bashrc" });
    const again = fakeEvent();
    m.w.ses.events["will-download"](again, downloadItem(LINK), m.wc);
    assert.equal(again.prevented, true, "the grant is spent");
    assert.deepEqual(m.w.states().at(-1).problem, { kind: "blocked", detail: "download" });
  });

  it("refuses a download nobody chose, and the owner's save asked by another view", async () => {
    const m = await menuWorld();
    const unasked = fakeEvent();
    m.w.ses.events["will-download"](unasked, downloadItem(LINK), m.wc);
    assert.equal(unasked.prevented, true);
    m.click(await m.rightClick({ linkURL: LINK }), "Save Link As…");
    await m.w.tabs.open("t2", "example.org");
    const elsewhere = fakeEvent();
    m.w.ses.events["will-download"](elsewhere, downloadItem(LINK), m.w.made[1].webContents);
    assert.equal(elsewhere.prevented, true);
  });
});
