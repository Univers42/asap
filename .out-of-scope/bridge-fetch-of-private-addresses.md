# A bridge fetch of private/LAN addresses for custom apps is out of scope

- Decided: 2026-12-06 · by devil (ADR 0087)
- Holds while: the bridge shares a host or network with internal services.

## The concept

The request: "My app runs on 192.168.x / a Tailscale IP / a docker host. Let the server check it, proxy its API, or let an admin allowlist it."

## Why not

The bridge host is the internal plane: Kong :8000, the docker 172.x networks and the Tailscale 100.64/10 peers. Any server-side fetch of a private address, whether through an allowlist, an admin knob or an env flag, gives a user-supplied URL a path into that plane. LAN apps stay Link-only, or Embed from the client only.

Reopen when: custom-app egress runs from an isolated egress-only worker, on a network with no route to the internal plane, with the isolation proven by a test that fails to reach Kong.
