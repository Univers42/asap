// The one owner's session for the files-only Local edition (groot ADR 0092, F7). There is no
// password: the main process mints a one-time handoff secret per launch and puts it in the
// window's URL hash, which never travels in a request; the app trades it once at
// /api/auth/bridge/consume for tokens in the bridge's own shapes (`osionos_v1.` access tokens,
// `osb_rt.` rotating refresh tokens). Everything is in memory and signed with a per-launch key,
// so a restart ends every session and nothing secret is written to disk.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const sameSecret = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

export function createLocalSession({ ownerId, ownerName = "Owner", workspaces, ttlSeconds = 3600, clock = () => Date.now() }) {
  const key = randomBytes(32);
  let handoff = b64url(randomBytes(32));
  const refreshTokens = new Map(); // token → {family, used}
  const revokedFamilies = new Set();

  const sign = (payload) => b64url(createHmac("sha256", key).update(payload).digest());

  function accessToken(family) {
    const claims = { sub: ownerId, iss: "osionos-bridge", aud: "osionos-app", exp: Math.floor(clock() / 1000) + ttlSeconds,
      workspace_ids: workspaces().map((w) => w._id), platform_role: "user", sid: family };
    const payload = b64url(JSON.stringify(claims));
    return `osionos_v1.${payload}.${sign(payload)}`;
  }

  function issue(family) {
    const refreshToken = `osb_rt.${b64url(randomBytes(32))}`;
    refreshTokens.set(refreshToken, { family, used: false });
    return { accessToken: accessToken(family), refreshToken, expiresAt: clock() + ttlSeconds * 1000 };
  }

  return {
    handoffToken: () => handoff,

    // The handoff is spent on first use, right or wrong: a guessed token burns the real one,
    // and the main process mints a fresh one only by reloading the window.
    consume(token) {
      const ok = handoff !== null && typeof token === "string" && sameSecret(token, handoff);
      handoff = null;
      if (!ok) return null;
      const tokens = issue(b64url(randomBytes(12)));
      const list = workspaces();
      return {
        ok: true,
        persona: { id: ownerId, email: "", password: "", name: ownerName, emoji: "🗂️", roleBadge: "Owner", workspaceIds: list.map((w) => w._id) },
        session: { userId: ownerId, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, privateWorkspaces: list, sharedWorkspaces: [] },
        expiresAt: new Date(tokens.expiresAt).toISOString(),
      };
    },

    rearm() { handoff = b64url(randomBytes(32)); return handoff; },

    // The claims of a valid, unexpired, unrevoked access token, or null.
    verify(authorization) {
      const token = String(authorization ?? "").replace(/^Bearer\s+/i, "");
      const [prefix, payload, signature, extra] = token.split(".");
      if (prefix !== "osionos_v1" || !payload || !signature || extra !== undefined || !sameSecret(signature, sign(payload))) return null;
      try {
        const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
        if (claims.sub !== ownerId || claims.exp * 1000 <= clock() || revokedFamilies.has(claims.sid)) return null;
        return claims;
      } catch { return null; }
    },

    // Rotation with reuse detection, as the bridge does: a refresh token presented twice
    // revokes its whole family (a copied token is worth one use at most).
    refresh(refreshToken) {
      const known = refreshTokens.get(refreshToken);
      if (!known) return { error: "refresh_token_invalid" };
      if (revokedFamilies.has(known.family)) return { error: "session_revoked" };
      if (known.used) { revokedFamilies.add(known.family); return { error: "refresh_token_reused" }; }
      known.used = true;
      return issue(known.family);
    },

    logout(authorization) {
      const token = String(authorization ?? "").replace(/^Bearer\s+/i, "");
      const [, payload] = token.split(".");
      try {
        const { sid } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
        if (this.verify(authorization)) revokedFamilies.add(sid);
      } catch { /* an unreadable token has no session to end */ }
    },
  };
}
