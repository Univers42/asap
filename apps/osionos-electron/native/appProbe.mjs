// One health check of one app address, from this device (Apps OS S1, ruling apps-os AO17). Pure:
// the resolver, the request and the address classes are injected, so the order of the checks is
// tested without Electron or a network. The order is the point: where the name resolves is
// compared with the class the address was recorded with BEFORE anything is sent, so a name that
// starts answering from another network gets no request at all.

const ADDRESS_CLASSES = new Set(["loopback", "lan", "tailnet", "public"]);
// Chromium's own error names, grouped by what the owner can do about them.
const FAILURES = [
  [/^net::ERR_(CERT_|SSL_|BAD_SSL_)/, "certificate"],
  [/^net::ERR_(NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED)$/, "unresolved"],
  [/^net::ERR_(TIMED_OUT|CONNECTION_TIMED_OUT)$/, "timeout"],
];

function portOf(url) {
  const { port, protocol } = new URL(url);
  return Number(port) || (protocol === "https:" ? 443 : 80);
}

function failureOf(error, signal) {
  if (signal?.aborted) return { outcome: "timeout", error: null };
  const code = /net::ERR_[A-Z_]+/.exec(String(error?.message ?? error))?.[0] ?? null;
  const outcome = FAILURES.find(([pattern]) => code && pattern.test(code))?.[1] ?? "unreachable";
  return { outcome, error: code };
}

// The classes a name resolved to, as one comparable word: "lan", or "lan+public" for a name
// with an address in each. null when any address is one no app may be reached at.
export function resolvedClass(addresses, classOf) {
  const classes = new Set();
  for (const address of addresses) {
    const one = classOf(address);
    if (one === null) return null;
    classes.add(one);
  }
  return [...classes].sort().join("+");
}

// resolve(host) => addresses[]; request(url, signal, { direct }) => { status, ip, proxied };
// classOf(address) => a class or null; ownPorts() => the ports this app listens on right now.
// `direct` is asked for everything that does not resolve public: a proxy never sees a private
// address (SB16). probe({ url, target, network }, pinned, signal) resolves to a result, never
// rejects. `pinned` is the class a NAMED endpoint resolved to the first time this device checked
// it; a literal address carries its class in `network`.
// Caveat: the name is resolved here and Chromium resolves it again to connect. An answer that
// changes in between gets one request out; it then reads "address_changed" from the address
// Chromium connected to. A first check of a name trusts whatever it resolves to (trust on first
// use): a name that was already pointed elsewhere before that check is not detected.
// Caveat: where only the proxy can resolve outside names, a public app reads "unresolved":
// nothing is sent to a name this device could not class first.
export function createAppProbe({ resolve, request, classOf, ownPorts = () => [], now = () => performance.now(), clock = () => Date.now() }) {
  return async function probe({ url, target = url, network }, pinned, signal) {
    const base = { ok: false, checkedAt: clock(), addresses: [], resolved: null, status: null, dnsMs: null, httpMs: null, error: null };
    const started = now();
    let addresses;
    try {
      addresses = await resolve(new URL(url).hostname.replace(/^\[|\]$/g, ""));
    } catch {
      return { ...base, outcome: "unresolved" };
    }
    const dnsMs = now() - started;
    if (addresses.length === 0) return { ...base, outcome: "unresolved", dnsMs };
    const resolved = resolvedClass(addresses, classOf);
    const seen = { ...base, addresses, resolved, dnsMs };
    if (resolved === null) return { ...seen, outcome: "refused_address" };
    const expected = ADDRESS_CLASSES.has(network) ? network : pinned;
    if (expected && resolved !== expected) return { ...seen, outcome: "address_changed" };
    // AO15: a port this app itself listens on is never asked; the set is read at each check.
    if (resolved.split("+").includes("loopback") && [...ownPorts()].includes(portOf(target))) return { ...seen, outcome: "refused_address" };
    const sent = now();
    let answer;
    try {
      answer = await request(target, signal, { direct: resolved !== "public" });
    } catch (e) {
      return { ...seen, ...failureOf(e, signal), httpMs: now() - sent };
    }
    const httpMs = now() - sent;
    // Through a proxy the connection is the proxy's, and only a public address is sent to one.
    // Otherwise the address Chromium connected to must be of a class the name resolved to; an
    // answer that names no address is trusted for a public one only.
    const connected = answer.ip ? classOf(answer.ip) : undefined;
    const moved = connected === undefined ? resolved !== "public" : !resolved.split("+").includes(connected);
    if (!answer.proxied && moved) return { ...seen, outcome: "address_changed", httpMs };
    // Any answer means a server is there: a 401 or a 503 is the app's business, not its absence.
    return { ...seen, ok: true, outcome: "up", status: answer.status, httpMs };
  };
}
