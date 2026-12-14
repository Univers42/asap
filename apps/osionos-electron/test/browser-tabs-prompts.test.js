"use strict";
// A page in the web tab never answers the app's own prompts for it (ADR 0109 BM4): the client
// certificate the owner holds is not offered to a site the tab opened.

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { fakeContents, fakeEvent } = require("./support/fake-browser");
const { world } = require("./support/browser-world");

const askCertificate = (app, contents) => {
  const event = fakeEvent();
  const answers = [];
  app.emit("select-client-certificate", event, contents, "https://example.com/", [{ subjectName: "owner" }], (...args) => answers.push(args));
  return { event, answers };
};

describe("the client certificate prompt", () => {
  it("answers the tab's page with no certificate", async () => {
    const app = new EventEmitter();
    const w = world({ app });
    await w.tabs.open("t1", "https://example.com/");
    const { event, answers } = askCertificate(app, w.made[0].webContents);
    assert.equal(event.prevented, true);
    assert.deepEqual(answers, [[]]);
  });

  it("leaves another window's prompt to the app", async () => {
    const app = new EventEmitter();
    const w = world({ app });
    await w.tabs.open("t1", "https://example.com/");
    const { event, answers } = askCertificate(app, fakeContents());
    assert.equal(event.prevented, false);
    assert.deepEqual(answers, []);
  });

  it("registers its answer once, however many tabs open", async () => {
    const app = new EventEmitter();
    const w = world({ app });
    await w.tabs.open("t1", "https://example.com/");
    await w.tabs.open("t2", "https://example.org/");
    assert.equal(app.listenerCount("select-client-certificate"), 1);
  });
});
