# A launcher AI guess through the hosted AI, or on by default, is out of scope

- Decided: 2026-12-14 · by devil (launcher completion ruling, LS32–LS33, docs/adr/DRAFT-launcher-completion-ruling.md)
- Holds while:
  - a hosted Quick AI call creates a conversation (osionos `src/widgets/top-bar/model/launcher/quickAiRun.ts:23-26`);
  - shared AI keys are quota-capped per day (OB10: 50 requests a day);
  - "loopback provider" means only http on localhost (apps/osionos-electron/native/aiProvider.mjs:22).

## The concept

The launcher asks an AI for gray completion text while the owner types. It goes through the hosted AI service (osionos-ai, `chat.send`) on the web build and on server profiles, and it is on by default when the configured provider is on localhost.

## Why not

- Through the hosted path, every 400 ms pause creates a conversation row and spends shared quota. A user typing would use 50 requests a day in minutes.
- A localhost base URL is often a proxy to a paid API, so "on by default when local" bills an owner who never chose it, and sends half-typed text to a third party.

Reopen when either of these is true:

- The hosted service has a guess endpoint that creates no conversation, has its own per-user quota separate from runs, and has a token cap enforced server-side.
- The desktop can prove that a provider is an on-device model: a process it started itself, not a URL.

See also: HC34 and HC34′ in the same ruling.
