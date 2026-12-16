"use strict";
// One web tab's view under guardView, with every callback recorded, shared by the view's guard
// and history tests.

const { guardView } = require("../../desktop-browser-view");
const { isOwnNetworkHost } = require("../../desktop-browser-url");
const { fakeContents } = require("./fake-browser");

function guarded({ from = "https://example.com/", shown = false, platform = "linux", isOwnNetwork = isOwnNetworkHost, history = null, hooks = {} } = {}) {
  const wc = fakeContents();
  const main = fakeContents();
  const seen = { loads: [], patches: [], chords: [], crashes: 0, chain: [] };
  guardView(wc, {
    chainUrl: () => from,
    isOwnNetwork,
    advanceChain: (url) => seen.chain.push(url),
    load: (url) => { seen.loads.push(url); return true; },
    report: (patch) => seen.patches.push(patch),
    isShown: () => shown,
    mainContents: () => main,
    onChord: (chord) => seen.chords.push(chord),
    onCrash: () => { seen.crashes += 1; },
    platform,
    history,
    ...hooks,
  });
  return { wc, main, seen };
}

module.exports = { guarded };
