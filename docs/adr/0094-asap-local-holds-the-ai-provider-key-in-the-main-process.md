# 0094. ASAP Local holds the AI provider key in the main process and fetches only the confirmed origin

- Status: accepted (2026-12-11), L4 cancel-on-blur waived: see below
- Date: 2026-12-11
- Deciders: devil (PROCEED-WITH-CONDITIONS); owner of apps/osionos-electron

## Context

- The files edition talks to main only through app:// routes in `native/localApi.mjs:87` (session-guarded `signedIn`), mirrored by `apps/osionos/app/src/shared/api/localFilesRoutes.json`.
- Precedent: DB attaches need a native confirm the page cannot answer (`desktop-databases.js:21,58`) and are sealed by `desktop-mounts.js:89-94`; on Linux `basic_text` the sealer writes plain text (0600 file).
- The main window CSP allows `connect-src https:` (`desktop-guards.js:194`): a script in the page can already send anything it can read to any https host. The key is safe only if the page never holds it.
- The web "This device" engine keeps its key in `localStorage` (`src/features/ai/model/deviceEngine.ts:19,46`), which a page script can read.
- `bridge-egress-guard.mjs:127` `assertPublicTarget` blocks private addresses — the opposite of what Ollama / LM Studio on loopback need.
- ADR 0092: no server, secrets never in the workspace folder. Prompts leaving the device are new egress.
- Unknown: whether a hostile .omd can run script in the page at all (not verified here); conditions assume it can.

## Decision

The provider key lives in main (sealed, userData), never in the renderer. Main fetches only the one origin the owner confirmed in a native dialog. The page sends messages and a model; it never sends a URL.

## Alternatives considered

- **Reuse the device engine in the renderer**: key in `localStorage`, readable by any page script, and exfiltrable through `connect-src https:`.
- **Run services/osionos-ai locally**: needs Postgres + Redis, violates ADR 0092.
- **Embed OpenBot/CopilotKit**: Bun + Postgres + Docker; same objection.

## Consequences

PROCEED-WITH-CONDITIONS L1–L12, the acceptance criteria:
L1 key never in a response, log or error; L2 chat takes no URL and fetches only the stored origin; L3 key bound to the full origin (scheme+host+port); L4 confirm shows the punycode host, one dialog pending, cancel on blur; L5 URL rule as a pure tested function; L6 unsealed storage disclosed before save; L7 bounds (body 1 MiB, 5 min total, 60 s idle, 8 MiB, one stream, abort); L8 upstream errors mapped to codes; L9 device engine off in the files edition; L10 route parity and capability; L11 the egress guard is not reused for loopback; L12 tests for each. Prompt text leaves the device by the owner's explicit choice; the confirm dialog says so. Tool calling is out of scope and needs a new ruling.

## Implementation note (2026-12-11)

L4's cancel-on-blur is not implemented: a native modal dialog takes focus from its own parent
window, so a blur handler would cancel every dialog the moment it opens. What holds instead:
one dialog at a time (409 `confirm_pending`), Cancel is both the default and the Escape answer,
and the dialog names the punycode host. A second review (agy, 2026-12-11) found the body limit
counted characters and that an abandoned stream kept the one-stream slot; both are fixed and
covered in `apps/osionos-electron/test/ai-chat.test.js`.
