# A bridge-side DSN envelope store (credential_ref for H6) is out of scope

- Decided: 2026-12-06 · by devil (H6 plane-2 ruling)
- Holds while: plane 2 must not reach internal stores (invariant P1)

## The concept

Seal external DSNs in the bridge using the osionos-ai envelope (a per-secret DEK, a KEK, and AAD bound to the owner). Store them in bridge-kv, and hand grobase only a `credential_ref`.

## Why not

- HC50 is already met by the control-plane seal ("DSN sealed or credential_ref", track-H ruling l.129, and `control-plane/internal/crypto/crypto.go:81`).
- To resolve the ref, plane 2 would have to reach bridge-kv on internal Redis. That breaks the egress fence P1 that is the whole point of plane 2.
- It creates a second secret store with its own rotation and leak surface.

## Prior requests

- 2026-12-06 (architect, design-plane2 D5 "extensible"): this proposal.

## Reopen when

grobase gains a credential provider that plane 2 can query without internal-network reach (for example a Vault namespace on an egress-allowed address), or the control-plane seal is found to fail HC50.
