"use strict";
// One row per right-click context: which items show, in Firefox's order, and what each click asks main to do.
const test = require("node:test");
const assert = require("node:assert/strict");
const { menuSections } = require("../desktop-page-menu-sections.js");

const PUBLIC = "https://example.com/";
const yes = () => true;
const no = () => false;
const full = { open: yes, external: yes, save: yes, search: true, back: true, forward: false, savePage: true, inspect: true, pictureInPicture: true };

function build(context, can = full) {
  const acts = [];
  const template = menuSections({ x: 5, y: 6, mediaType: "none", ...context }, can, (name, value) => acts.push([name, value]));
  return { template, acts, labels: template.filter((entry) => entry.label).map((entry) => entry.label) };
}
const press = (built, label) => built.template.find((entry) => entry.label === label).click();

const ROWS = [
  ["bare page", {}, ["Back", "Forward", "Reload", "Save Page As…", "Print…", "Select All", "Inspect"]],
  ["link", { linkURL: PUBLIC, linkText: "ex" }, ["Open Link in New Tab", "Open Link in System Browser", "Save Link As…", "Copy Link Address", "Copy Link Text", "Inspect"]],
  ["image", { mediaType: "image", srcURL: `${PUBLIC}a.png` }, ["Open Image in New Tab", "Save Image As…", "Copy Image", "Copy Image Address", "Inspect"]],
  ["linked image", { mediaType: "image", srcURL: `${PUBLIC}a.png`, linkURL: PUBLIC }, ["Open Link in New Tab", "Open Link in System Browser", "Save Link As…", "Copy Link Address", "Open Image in New Tab", "Save Image As…", "Copy Image", "Copy Image Address", "Inspect"]],
  ["playing video", { mediaType: "video", srcURL: `${PUBLIC}v.mp4`, mediaFlags: { isPaused: false, isMuted: false, hasAudio: true, canLoop: true, isLooping: false, canToggleControls: true, isControlsVisible: true, canShowPictureInPicture: true } },
    ["Pause", "Mute", "Loop", "Show Controls", "Picture-in-Picture", "Playback Speed", "Open Video in New Tab", "Save Video As…", "Copy Video Address", "Inspect"]],
  ["paused muted audio", { mediaType: "audio", srcURL: `${PUBLIC}a.mp3`, mediaFlags: { isPaused: true, isMuted: true, hasAudio: true } }, ["Play", "Unmute", "Playback Speed", "Open Audio in New Tab", "Save Audio As…", "Copy Audio Address", "Inspect"]],
  ["video in error", { mediaType: "video", srcURL: `${PUBLIC}v.mp4`, mediaFlags: { inError: true } }, ["Open Video in New Tab", "Save Video As…", "Copy Video Address", "Inspect"]],
  ["canvas", { mediaType: "canvas" }, ["Copy Image", "Inspect"]],
  ["selection", { selectionText: "  hello world  " }, ["Copy", "Search the Web for “hello world”", "Inspect"]],
  ["editable", { isEditable: true, selectionText: "x", editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true } },
    ["Undo", "Redo", "Cut", "Copy", "Paste", "Paste as Plain Text", "Delete", "Select All", "Search the Web for “x”", "Inspect"]],
  ["plugin (PDF viewer)", { mediaType: "plugin" }, ["Back", "Forward", "Reload", "Inspect"]],
];

for (const [name, context, labels] of ROWS) {
  test(`${name}: ${labels.length} items in order`, () => assert.deepEqual(build(context).labels, labels));
}

test("every context Firefox tells apart: mail and phone links, a selected address, a frame, a loading page", () => {
  assert.deepEqual(build({ linkURL: "mailto:a%40b.example?subject=x" }).labels, ["Copy Email Address", "Inspect"]);
  assert.deepEqual(build({ linkURL: "tel:+33%20612" }).labels, ["Copy Phone Number", "Inspect"]);
  const email = build({ linkURL: "mailto:a%40b.example?subject=x" });
  press(email, "Copy Email Address");
  assert.deepEqual(email.acts, [["copy-text", "a@b.example"]]);
  assert.deepEqual(build({ linkURL: "mailto:%E0%A4%A" }).labels, ["Copy Email Address", "Inspect"], "a malformed escape still copies");
  assert.deepEqual(build({ selectionText: " https://example.com/x " }).labels, ["Open Link in New Tab", "Copy", "Search the Web for “https://example.com/x”", "Inspect"]);
  assert.deepEqual(build({ selectionText: "https://192.168.1.1/" }, { ...full, open: no }).labels, ["Copy", "Search the Web for “https://192.168.1.1/”", "Inspect"]);
  const framed = build({}, { ...full, frameUrl: "https://frame.example/" });
  const frame = framed.template.find((entry) => entry.label === "This Frame");
  assert.deepEqual(frame.submenu.map((entry) => entry.label), ["Reload Frame", "Open Frame in New Tab", "Copy Frame Address"]);
  frame.submenu[2].click();
  assert.deepEqual(framed.acts, [["copy-text", "https://frame.example/"]]);
  assert.deepEqual(build({}, { ...full, loading: true }).labels.slice(0, 3), ["Back", "Forward", "Stop"]);
  const video = build({ mediaType: "video", srcURL: "https://e.example/v.mp4", mediaFlags: { isPaused: true } });
  const speed = video.template.find((entry) => entry.label === "Playback Speed");
  assert.deepEqual(speed.submenu.map((entry) => entry.label), ["0.5×", "0.75×", "1×", "1.25×", "1.5×", "2×"]);
  speed.submenu[4].click();
  assert.deepEqual(video.acts, [["media", "rate-1.5"]]);
});

test("a URL main refuses to open or save gets copy items only", () => {
  const built = build({ linkURL: "http://192.168.1.1/", mediaType: "image", srcURL: "file:///etc/passwd" }, { ...full, open: no, external: no, save: no, inspect: false });
  assert.deepEqual(built.labels, ["Copy Link Address", "Copy Image", "Copy Image Address"]);
});

test("a LAN link may open in a tab from a LAN page but never goes to the system browser", () => {
  assert.deepEqual(build({ linkURL: "http://192.168.1.1/" }, { ...full, external: no, inspect: false }).labels, ["Open Link in New Tab", "Save Link As…", "Copy Link Address"]);
});

test("groups join with one separator and no empty group leaves one", () => {
  const { template } = build({ linkURL: PUBLIC }, { open: no, external: no, save: no });
  assert.deepEqual(template.map((entry) => entry.type || entry.label), ["Copy Link Address"]);
  const kinds = build({}).template.map((entry) => entry.type || "item");
  assert.deepEqual(kinds, ["item", "item", "item", "separator", "item", "item", "item", "separator", "item"]);
});

test("each click names its action and the value it acts on", () => {
  const link = build({ linkURL: PUBLIC, linkText: "ex" });
  for (const label of ["Open Link in New Tab", "Open Link in System Browser", "Save Link As…", "Copy Link Address", "Copy Link Text", "Inspect"]) press(link, label);
  assert.deepEqual(link.acts, [["open-tab", PUBLIC], ["open-external", PUBLIC], ["save", PUBLIC], ["copy-text", PUBLIC], ["copy-text", "ex"], ["inspect", { x: 5, y: 6 }]]);
  const video = build({ mediaType: "video", srcURL: `${PUBLIC}v.mp4`, mediaFlags: { isPaused: true, hasAudio: true, canLoop: true } });
  for (const label of ["Play", "Mute", "Loop"]) press(video, label);
  assert.deepEqual(video.acts, [["media", "play"], ["media", "mute"], ["media", "loop"]]);
  const long = build({ selectionText: "a".repeat(40) });
  press(long, `Search the Web for “${"a".repeat(24)}…”`);
  assert.deepEqual(long.acts, [["search", "a".repeat(40)]]);
});

test("states come from Chromium's flags: disabled edits, checked toggles, no audio track", () => {
  const field = build({ isEditable: true, editFlags: { canPaste: true } }).template;
  assert.equal(field.find((entry) => entry.label === "Paste").enabled, true);
  assert.equal(field.find((entry) => entry.label === "Cut").enabled, false);
  const video = build({ mediaType: "video", mediaFlags: { hasAudio: false, canLoop: true, isLooping: true } }).template;
  assert.equal(video.find((entry) => entry.label === "Mute").enabled, false);
  assert.equal(video.find((entry) => entry.label === "Loop").checked, true);
  assert.equal(build({}).template.find((entry) => entry.label === "Forward").enabled, false);
});

test("a preview keeps navigation and its file items in every context, and saves its own image", () => {
  const files = [{ label: "Show Source", click: () => {} }];
  const can = { open: no, external: no, save: no, isPreview: true, savePreviewImage: true, fileItems: files };
  assert.deepEqual(build({ mediaType: "image", srcURL: "asap-preview://x/a.png" }, can).labels, ["Save Image As…", "Copy Image", "Copy Image Address", "Back", "Forward", "Reload", "Show Source"]);
  assert.deepEqual(build({ selectionText: "s" }, can).labels, ["Copy", "Back", "Forward", "Reload", "Show Source"]);
});
