"use strict";
// The native boxes the page's requests wait on. Each is the owner's only way to say yes: the
// refusal (Cancel, Keep off) is first, the default and the Escape answer, so a page script, a stray
// Enter or a closed box all say no. The texts live here together so one reading shows everything
// ASAP asks.

/**
 * Every box main asks the owner with, machine and files-frame alike (MS47): `buttons` is
 * [refusal, yes], and true only for a click on the second. `parents` is [] or [window].
 */
async function askOwner(dialog, parents, box) {
  const { response } = await dialog.showMessageBox(...parents, { type: "question", ...box, defaultId: 0, cancelId: 0, noLink: true });
  return response === 1;
}

const yes = (dialog, parent, box) => askOwner(dialog, parent(), box);
const tell = (dialog, parent, box) => dialog.showMessageBox(...parent(), { type: "info", buttons: ["OK"], ...box, defaultId: 0, cancelId: 0, noLink: true });

/** The boxes, given Electron's dialog and the window they should sit on (null: none). */
function createConfirms({ dialog, window = () => null }) {
  const onWindow = () => { const win = window(); return win && !win.isDestroyed() ? [win] : []; };
  const free = () => [];
  return {
    // An attach asked for by the app's page: only the owner's click lets the router dial it.
    confirmAttach: ({ engine, name, where }) => yes(dialog, free, {
      buttons: ["Cancel", "Attach"], title: "Attach a database",
      message: `Attach the ${engine} database "${name}"?`, detail: `ASAP will connect to ${where} with the credentials you entered.`,
    }),
    // An AI provider saved by the page (ADR 0094 L4): the host is the URL parser's punycode form, so a
    // look-alike Unicode name shows as xn--….
    confirmProvider: ({ host, loopback }) => yes(dialog, onWindow, {
      buttons: ["Cancel", "Use this provider"], title: "Use an AI provider",
      message: `Send AI prompts to ${host}?`,
      detail: loopback ? `${host} is on this computer: prompts stay on this device.` : `Prompts and the text you ask about will leave this device for ${host}, with the key you entered.`,
    }),
    // An app's key saved by the page (integrations ruling IN7, IN10): what is kept and where it goes.
    confirmConnect: ({ app, checks }) => yes(dialog, onWindow, {
      buttons: ["Cancel", "Connect"], title: "Connect an app",
      message: `Connect ${app}?`,
      detail: `${checks ? `ASAP will check the key with ${app} now, then keep` : "ASAP keeps"} it on this computer. It is sent only to ${app}'s own service, when you run one of its actions.`,
    }),
    // The owner's own Composio key (integrations ruling IN29): what leaves this computer once it is kept.
    confirmComposio: () => yes(dialog, onWindow, {
      buttons: ["Cancel", "Use Composio"], title: "Connect Composio",
      message: "Use your Composio key in ASAP?",
      detail: "The apps you sign in to through Composio keep their logins on Composio's cloud, not on this computer. Composio sees what each action sends and what it answers, and Composio's own terms and data use apply. ASAP keeps the key on this computer and sends it only to Composio.",
    }),
    // One Composio tool run (security review C1): the page names the tool, only this box lets it go.
    confirmComposioRun: ({ tool, app, fields }) => yes(dialog, onWindow, {
      buttons: ["Cancel", "Run"], title: "Run an app's tool",
      message: `Run ${tool}?`,
      detail: `Composio will run it with your ${app} login${fields.length ? `, with: ${fields.join(", ")}` : ""}. What it changes in ${app} cannot be undone from ASAP.`,
    }),
    // A system named by the page (ruling systems-p1 S1): the name and host the owner is about to store.
    confirmSystem: ({ label, host }) => yes(dialog, onWindow, {
      buttons: ["Cancel", "Save system"], title: "Save a system",
      message: `Save the system "${label}"?`, detail: `ASAP will remember ${host} under this name. It connects to nothing now.`,
    }),
    // Box 1 of a machine (ruling machines-ssh MS14): every route it would dial, before it dials one.
    confirmRoutes: ({ label, routes }) => yes(dialog, onWindow, {
      buttons: ["Cancel", "Contact the machine"], title: "Add a machine",
      message: `Add the machine "${label}"?`,
      detail: ["ASAP will ask each route for the machine's host key, then show it to you:", ...routes.map(routeLine)].join("\n"),
    }),
    // Box 2 (MS15, MS45): the owner compares this fingerprint with the machine's own before ASAP pins
    // it. The one key pinned is the only key named: a count of others read as if they were trusted too.
    confirmKey: ({ label, type, fingerprint, routes }) => yes(dialog, onWindow, {
      buttons: ["Cancel", "Trust and add"], title: "Trust a machine's key",
      message: `Trust this key for the machine "${label}"?`,
      detail: [fingerprint, type, `Answered on: ${routes.join(", ")}`,
        `Compare with \`ssh-keygen -lf /etc/ssh/ssh_host_${keyFile(type)}_key.pub\` on that machine.`].join("\n"),
    }),
    // Programs inside a tab (ruling PP16): the three things that change once it is on.
    confirmProgramPanes: () => yes(dialog, onWindow, {
      buttons: ["Keep off", "Turn on"], title: "Programs inside ASAP",
      message: "Open programs inside a tab?",
      detail: "On this X11 session, a program you open from Apps shows inside an ASAP tab. While that tab is active, what you type goes to that program. Turning this off hands every program back to the desktop, still running.",
    }),
    // S10 MD1, MD21: macOS docking. The grant is the system's, so turning off cannot revoke it; an
    // "on" choice that macOS no longer trusts says how to grant again instead of prompting again.
    confirmMacDock: ({ on, trusted }) => yes(dialog, onWindow, {
      buttons: on ? ["Turn off", "Keep on"] : ["Keep off", "Turn on"], title: "Programs inside ASAP",
      message: on ? "Keep programs inside a tab?" : "Open programs inside a tab?",
      detail: [
        "A program you open from Apps sits over its ASAP tab, in its own window. While you work in it, what you type goes to that program.",
        on && !trusted ? "macOS no longer lets ASAP move other programs' windows. To grant it again: System Settings > Privacy & Security > Accessibility, remove ASAP with the minus button, then add it back and turn it on." : "",
        on ? "" : "macOS asks once to let ASAP move other programs' windows (Accessibility).",
        "Turning this off puts every program back where it was. The Accessibility grant stays until you remove it in System Settings > Privacy & Security > Accessibility.",
      ].filter(Boolean).join("\n\n"),
    }),
    // S10 MD25: the dock's helper kept dying, so docking stopped by itself. Told, never asked.
    tellMacDockOff: () => tell(dialog, onWindow, {
      title: "Programs inside ASAP",
      message: "Programs stay in their own windows until you restart ASAP.",
      detail: "The part of ASAP that keeps programs inside a tab stopped working several times, so it turned itself off. Your programs were not closed: any that were hidden are still running, and Cmd-Tab or the Dock brings them back.",
    }),
  };
}

const routeLine = ({ name, user, host, port }) => `${name} — ${user}@${host.includes(":") ? `[${host}]` : host}:${port}`;
const keyFile = (type) => (type.startsWith("ecdsa-") ? "ecdsa" : type.replace(/^ssh-/, ""));

module.exports = { askOwner, createConfirms };
