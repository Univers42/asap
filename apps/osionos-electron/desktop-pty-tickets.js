// A cwd ticket (ADR 0109 U1): main resolves a folder from a granted root and hands the terminal
// view an opaque id; the view's next create spawns there. A ticket is deleted on its first lookup,
// valid or not, so a replay, a foreign view or a late caller gets nothing.
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");

// Caveat: a ticket left unused for 30 s is dropped, so a view that loads slower than that opens
// nothing for that click; the owner clicks again.
const TICKET_LIFETIME_MS = 30_000;

async function isSameDirectory(cwdReal) {
  try {
    if ((await fs.realpath(cwdReal)) !== cwdReal) return false;
    return (await fs.stat(cwdReal)).isDirectory();
  } catch {
    return false;
  }
}

function createPtyTickets({ now = Date.now } = {}) {
  const live = new Map();

  const sweep = () => {
    for (const [id, ticket] of live) if (ticket.expires <= now()) live.delete(id);
  };

  // input is a Run Task line main already confirmed (WB40); the view never sees it.
  function mint({ windowId, viewId, cwdReal, input }) {
    sweep();
    const id = randomBytes(16).toString("hex");
    live.set(id, { windowId, viewId, cwdReal, input, expires: now() + TICKET_LIFETIME_MS });
    return id;
  }

  // Caveat: node-pty takes a path, so a folder swapped between this realpath and the shell's chdir
  // lands the shell elsewhere. The cwd grants no privilege (the shell can cd anywhere), so the gap
  // is bounded to where the prompt starts.
  async function take(id, viewId) {
    const ticket = typeof id === "string" ? live.get(id) : undefined;
    if (ticket) live.delete(id);
    if (!ticket || ticket.expires <= now() || ticket.viewId !== viewId) return null;
    if (!(await isSameDirectory(ticket.cwdReal))) return null;
    return typeof ticket.input === "string" ? { cwd: ticket.cwdReal, input: ticket.input } : { cwd: ticket.cwdReal };
  }

  return { mint, take, size: () => live.size };
}

module.exports = { createPtyTickets, isSameDirectory, TICKET_LIFETIME_MS };
