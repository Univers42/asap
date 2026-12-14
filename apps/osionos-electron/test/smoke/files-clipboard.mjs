// The clipboard as the files smoke reads and sets it: through the app page's own navigator.clipboard
// under CDP focus emulation (the page has no focus under a bare Xvfb).
// Caveat: this is Chromium's view of the clipboard, not another X client's, so a write only Chromium
// could see would pass.
async function underFocus(c, expression) {
  await c.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  try {
    const answer = await c.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true, userGesture: true, expression });
    return answer.result?.result?.value ?? null;
  } finally {
    await c.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  }
}

export const clipboardText = (c) => underFocus(c, `navigator.clipboard.readText().catch((e) => "refused: " + e.message)`);

export const clipboardWrite = (c, text) => underFocus(c, `navigator.clipboard.writeText(${JSON.stringify(text)}).then(() => true, (e) => "refused: " + e.message)`);
