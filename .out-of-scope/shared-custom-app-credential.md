# One credential shared by every user of a custom app is out of scope

- Decided: 2026-12-06 · by devil (ADR 0087)
- Holds while: AI and automation can call custom-app APIs on behalf of members.

## The concept

The request: "When I share or publish my API app, members use my API key, so they don't need their own."

## Why not

Every member, and every member's AI (page content taints the AI's calls, AM3), would act as the creator's API identity. That is a confused deputy with an exfiltration path through query arguments. Credentials are sealed per user and are never shared or published.

Reopen when: the upstream supports delegated per-user tokens (OAuth with a persistent broker), or a per-member scope that cannot be escalated is enforced server-side and audited.
