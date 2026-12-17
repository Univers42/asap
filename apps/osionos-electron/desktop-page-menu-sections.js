"use strict";
// Which items a right-click shows, in Firefox's order (nsContextMenu.initItems: open, navigation,
// image, media, save, clipboard), from the context Electron's context-menu params report. Pure:
// `can` holds the checks main ran (may this URL open, be saved; is this a preview) and `act(name,
// value)` performs a click, so the table tests need no Electron. Empty groups drop and groups join
// with one separator, as Firefox's showHideSeparators leaves them.

const SEARCH_LABEL_MAX = 24;
const SPEEDS = ["0.5", "0.75", "1", "1.25", "1.5", "2"];
// Firefox's onPlainTextLink: selected text that is itself one http(s) address.
const PLAIN_LINK = /^https?:\/\/\S+$/iu;

const decoded = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

const item = (label, act, name, value, extra = {}) => ({ label, click: () => act(name, value), ...extra });

const MEDIA_KINDS = new Set(["image", "video", "audio", "canvas"]);
const isBare = (context) => !context.linkURL && !MEDIA_KINDS.has(context.mediaType) && !context.selectionText && !context.isEditable;

function linkGroups(context, can, act) {
  const url = String(context.linkURL || "");
  if (!url) return [];
  // Firefox's context-copyemail / context-copyphone: the address without its scheme, nothing to open.
  const contact = /^(mailto|tel):(.*)$/iu.exec(url);
  if (contact) {
    const label = contact[1].toLowerCase() === "mailto" ? "Copy Email Address" : "Copy Phone Number";
    return [[item(label, act, "copy-text", decoded(contact[2].split("?")[0]))]];
  }
  const opens = [
    ...(can.open(url) ? [item("Open Link in New Tab", act, "open-tab", url)] : []),
    ...(can.external(url) ? [item("Open Link in System Browser", act, "open-external", url)] : []),
  ];
  const keeps = [
    ...(can.save(url) ? [item("Save Link As…", act, "save", url)] : []),
    item("Copy Link Address", act, "copy-text", url),
    ...(context.linkText ? [item("Copy Link Text", act, "copy-text", String(context.linkText))] : []),
  ];
  return [opens, keeps];
}

function imageGroups(context, can, act) {
  if (context.mediaType === "canvas") return [[item("Copy Image", act, "copy-image", { x: context.x, y: context.y })]];
  if (context.mediaType !== "image") return [];
  const url = String(context.srcURL || "");
  return [
    url && can.open(url) ? [item("Open Image in New Tab", act, "open-tab", url)] : [],
    [
      ...(can.savePreviewImage ? [item("Save Image As…", act, "save-preview-image")] : url && can.save(url) ? [item("Save Image As…", act, "save", url)] : []),
      item("Copy Image", act, "copy-image", { x: context.x, y: context.y }),
      ...(url ? [item("Copy Image Address", act, "copy-text", url)] : []),
    ],
  ];
}

// The flags are Chromium's reading of the element under the pointer (Electron MediaFlags).
function mediaGroups(context, can, act) {
  if (context.mediaType !== "video" && context.mediaType !== "audio") return [];
  const flags = context.mediaFlags || {};
  const noun = context.mediaType === "video" ? "Video" : "Audio";
  const url = String(context.srcURL || "");
  const controls = flags.inError ? [] : [
    item(flags.isPaused ? "Play" : "Pause", act, "media", flags.isPaused ? "play" : "pause"),
    item(flags.isMuted ? "Unmute" : "Mute", act, "media", flags.isMuted ? "unmute" : "mute", { enabled: flags.hasAudio !== false }),
    ...(flags.canLoop ? [item("Loop", act, "media", "loop", { type: "checkbox", checked: Boolean(flags.isLooping) })] : []),
    ...(flags.canToggleControls ? [item("Show Controls", act, "media", "controls", { type: "checkbox", checked: Boolean(flags.isControlsVisible) })] : []),
    ...(flags.canShowPictureInPicture && can.pictureInPicture ? [item("Picture-in-Picture", act, "media", "pip", { type: "checkbox", checked: Boolean(flags.isShowingPictureInPicture) })] : []),
    { label: "Playback Speed", submenu: SPEEDS.map((speed) => item(`${speed}×`, act, "media", `rate-${speed}`)) },
  ];
  const keeps = url ? [
    ...(can.open(url) ? [item(`Open ${noun} in New Tab`, act, "open-tab", url)] : []),
    ...(can.save(url) ? [item(`Save ${noun} As…`, act, "save", url)] : []),
    item(`Copy ${noun} Address`, act, "copy-text", url),
  ] : [];
  return [controls, keeps];
}

// Chromium says what the field can do now (editFlags); the commands act on the field itself.
function editGroups(context, act) {
  if (!context.isEditable) return [];
  const flags = context.editFlags || {};
  const edit = (label, command, flag) => item(label, act, "edit", command, { enabled: Boolean(flags[flag]) });
  return [
    [edit("Undo", "undo", "canUndo"), edit("Redo", "redo", "canRedo")],
    [edit("Cut", "cut", "canCut"), edit("Copy", "copy", "canCopy"), edit("Paste", "paste", "canPaste"), edit("Paste as Plain Text", "pasteAndMatchStyle", "canPaste"), edit("Delete", "delete", "canDelete")],
    [edit("Select All", "selectAll", "canSelectAll")],
  ];
}

function selectionGroups(context, can, act) {
  const text = String(context.selectionText || "").trim();
  if (!text) return [];
  const shown = text.length > SEARCH_LABEL_MAX ? `${text.slice(0, SEARCH_LABEL_MAX)}…` : text;
  const plainLink = !context.linkURL && PLAIN_LINK.test(text) && can.open(text);
  return [[
    ...(plainLink ? [item("Open Link in New Tab", act, "open-tab", text)] : []),
    ...(context.isEditable ? [] : [item("Copy", act, "edit", "copy")]),
    ...(can.search ? [item(`Search the Web for “${shown}”`, act, "search", text)] : []),
  ]];
}

function pageGroups(context, can, act) {
  if (!isBare(context) && !can.isPreview) return [];
  const navigation = [
    item("Back", act, "back", undefined, { enabled: Boolean(can.back) }),
    item("Forward", act, "forward", undefined, { enabled: Boolean(can.forward) }),
    can.loading ? item("Stop", act, "stop") : item("Reload", act, "reload"),
  ];
  const page = isBare(context) && context.mediaType !== "plugin" ? [
    ...(can.savePage ? [item("Save Page As…", act, "save-page"), item("Print…", act, "print")] : []),
    item("Select All", act, "edit", "selectAll"),
  ] : [];
  return [navigation, page];
}

// Firefox's "This Frame": a right-click inside a frame other than the top one (can.frameUrl).
function frameGroups(can, act) {
  const url = can.frameUrl;
  if (!url) return [];
  return [[{ label: "This Frame", submenu: [
    item("Reload Frame", act, "reload-frame"),
    ...(can.open(url) ? [item("Open Frame in New Tab", act, "open-tab", url)] : []),
    item("Copy Frame Address", act, "copy-text", url),
  ] }]];
}

/** The template for one right-click: `context` is Electron's params, `can` main's checks, `act(name, value)` the click. */
function menuSections(context, can, act) {
  const groups = [
    ...linkGroups(context, can, act),
    ...imageGroups(context, can, act),
    ...mediaGroups(context, can, act),
    ...editGroups(context, act),
    ...selectionGroups(context, can, act),
    ...pageGroups(context, can, act),
    ...frameGroups(can, act),
    can.fileItems || [],
    can.inspect ? [item("Inspect", act, "inspect", { x: context.x, y: context.y })] : [],
  ];
  return groups.filter((group) => group.length > 0).flatMap((group, index) => (index > 0 ? [{ type: "separator" }, ...group] : group));
}

module.exports = { menuSections };
