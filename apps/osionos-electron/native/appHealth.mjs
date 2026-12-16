// Which app addresses this device checks, and what it last saw (Apps OS S1, ruling apps-os
// AO19, AO20, AO21, AO24). Pure: the rows, the address reader, the probe, the scheduler, the
// consent and the pin stores are injected. Nothing is checked at launch: an app joins the
// checks when its owner opens, adds or re-addresses it in this run, and only that app. What
// this holds never leaves the device: there is no bridge call in this file or below it, and
// `onChange` goes to the app's own window only.

const keyOf = (scope, appId, endpointId) => JSON.stringify([scope, appId, endpointId]);

// rows() => the app rows; endpointsOf(row) => [{ id, url, origin, network, healthPath }] and
// targetOf(endpoint) => the URL to ask (both the app's own readers, from the codec);
// probe(endpoint, pinned, signal); createScheduler({ probe, onResult }); consent: probeConsent's
// store; pins: { get(key), set(key, value), deleteApp(scope, appId) }; onChange(state).
export function createAppHealth({ scope, rows, endpointsOf, targetOf, probe, createScheduler, consent, pins, onChange = () => {} }) {
  const targets = new Map();
  const states = new Map();
  // The apps the owner touched in this run. Caveat: an app nobody opened since launch shows no
  // health at all, even if it was checked yesterday; that is AO24's zero requests at launch.
  const active = new Set();

  const publish = (key, state) => {
    states.set(key, state);
    onChange(state);
  };
  const scheduler = createScheduler({
    probe: async (key, signal) => {
      const target = targets.get(key);
      if (!target) return false;
      const result = await probe(target.endpoint, pins.get(key) ?? null, signal);
      // The first answer of a named address is what later checks are compared with. Not when the
      // address moved while this check was out: its answer belongs to the old one.
      if (result.ok && target.endpoint.network === "named" && targets.get(key) === target && !pins.get(key)) pins.set(key, result.resolved);
      return result;
    },
    // One origin is asked at most once per interval, however many apps or paths name it.
    addressOf: (key) => targets.get(key)?.endpoint.origin ?? key,
    onResult: (key, { state, failures, detail: answer }) => {
      const target = targets.get(key);
      if (!target) return;
      // The scheduler gives no detail when it aborted a check that ran out of time.
      const detail = answer || { ok: false, outcome: "timeout" };
      // Hysteresis is the scheduler's (up after one answer; down at the first miss of an address
      // never seen answering, after three misses of one that was); a changed or refused address
      // is a fact about the address, shown at once.
      const shown = detail.ok || detail.outcome === "address_changed" || detail.outcome === "refused_address" ? detail.outcome : state;
      publish(key, { appId: target.appId, endpointId: target.endpoint.id, origin: target.endpoint.origin, state: shown === "unknown" ? "checking" : shown, failures, ...detail });
    },
  });

  function wanted() {
    const found = new Map();
    for (const row of rows()) {
      if (!active.has(row._id)) continue;
      for (const endpoint of endpointsOf(row)) {
        // A named address is treated as private until it is seen to resolve public: fail closed.
        const isPrivate = endpoint.network !== "public";
        if (!consent.allowedToProbe({ scope, appId: row._id, origin: endpoint.origin, isPrivate })) continue;
        found.set(keyOf(scope, row._id, endpoint.id), { appId: row._id, endpoint: { ...endpoint, target: targetOf(endpoint) } });
      }
    }
    return found;
  }

  function drop(key) {
    const { appId, endpoint } = targets.get(key);
    scheduler.untrack(key);
    targets.delete(key);
    states.delete(key);
    onChange({ appId, endpointId: endpoint.id, origin: endpoint.origin, state: "removed" });
  }

  // Tracks every consented address of the current rows and drops the rest. An address whose
  // target moved is dropped and tracked again, so its state restarts from "checking".
  function sync() {
    const next = wanted();
    for (const [key, old] of targets) {
      const now = next.get(key);
      if (!now || now.endpoint.target !== old.endpoint.target || now.endpoint.network !== old.endpoint.network) drop(key);
    }
    for (const [key, target] of next) {
      if (targets.has(key)) continue;
      targets.set(key, target);
      publish(key, { appId: target.appId, endpointId: target.endpoint.id, origin: target.endpoint.origin, state: "checking" });
      scheduler.track(key);
    }
  }

  function grant(row) {
    active.add(row._id);
    for (const endpoint of endpointsOf(row)) consent.grant({ scope, appId: row._id, origin: endpoint.origin });
  }

  function forget(appId) {
    consent.clearApp({ scope, appId });
    pins.deleteApp(scope, appId);
  }

  return {
    // The owner's own act on this device (opening the app's info, asking for a check): the
    // consent AO19 waits for. Unknown ids are ignored.
    check(appId) {
      const row = rows().find((item) => item._id === appId);
      if (!row) return;
      grant(row);
      sync();
    },
    // A row written through this device's own API. The owner typed the address here, so a new or
    // moved address is consented to; a moved one first loses what was agreed for the old one.
    written({ row, change }) {
      if (change === "removed" || change === "address") forget(row._id);
      if (change === "removed") active.delete(row._id);
      if (change === "created" || change === "address") grant(row);
      sync();
    },
    list: () => [...states.values()],
    // The class a NAMED address of this app first resolved to, for the app's views (AO33): the
    // same pin the checks compare with, so a view and a check cannot disagree on an address.
    pinsOf: (appId) => ({
      get: (endpoint) => pins.get(keyOf(scope, appId, endpoint.id)),
      set: (endpoint, word) => pins.set(keyOf(scope, appId, endpoint.id), word),
    }),
    pause: () => scheduler.pause(),
    resume: () => scheduler.resume(),
    size: () => targets.size,
  };
}
