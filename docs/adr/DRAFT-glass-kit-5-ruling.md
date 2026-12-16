# DRAFT — Glass kit 5: the launcher's morph as one rounded box, and a real-time clock (devil ruling 2026-12-16)
Status: ruled PROCEED-WITH-CONDITIONS; number at commit time from origin/develop. Worktree /mnt/storage/dlesieur/wt/cli-glass-morph (cli/glass-morph, base a98b5ef6a), osionos-ui da40815 + uncommitted P16–P20.
## Context (verified)
- `stepSpring` is closed-form (kit/engine.ts:314-335): one 0.1 s step lands where short steps would. Settled springs snap to target (:333-335).
- P16 changes only the kit loops (kit/engine.ts:3118, :3149). Switches and sliders run on vendor/runtime.ts:820 (via useGlassCanvas; Toggle.tsx:21, RangeInput.tsx:7), still capped at 1/30: the plan's "every glass motion" overstates the blast.
- Non-spring per-frame code in the kit: `min(1, dt*k)` eases (glass-layer.tsx:749,751,757; engine.ts:3154, :2362) are bounded (no overshoot) and snap at k ≥ 10 with dt 0.1; linear countdowns (glass-popup.tsx:341,347,352,360,464,504; glass-layer.tsx:725,727,746) stay real-time but coarser: LIST_OUT 0.07 and closeFade 0.12 end in one late frame.
- P11 typed-frame skip (engine.ts:3140-3145) sets `last = now` without stepping: that frame's time is still lost, unchanged.
- Box vars are written in `carry`, called only from `lens` (glass-popup.tsx:1303-1305); removal needs a lens call on a `rested` frame.
- P20 frostTo 0.85 > contentFade 0.75: between calm 0.75 and 0.85 the content is fully opaque over a card that is not.
## Decision
PwC K5-1..K5-12 (see devil memory glass-kit-5-verdict). Develop/beta and a Linux release may ship before a Mac GPU measurement; develop→main and any Mac package wait for G4-18b/G4-29 on the owner's Mac.
## Alternatives
- Remove the clock cap: a 1 s stall would skip a whole opening. Rejected.
- Keep the clip on `--glass-out`: the straight CSS edge the owner rejected. Rejected.
## Consequences
Conditions become acceptance criteria; the kill criteria revert P16 alone (one constant) or P17–P20 alone (MORPH values back to upstream: round 1, drop 60, labelBack 0, frost 0/0.05, CSS fallback-only).
