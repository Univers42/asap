// Apps OS device-side probe-consent store (/mnt/storage/dlesieur/research/rulings/apps-os.md AO19).
// Inject storage so consent decisions stay pure and need no clock, Electron or network access.

function validate(value) {
  if (typeof value !== "string" || !value.length || value.length > 512 || /\p{Cc}/u.test(value)) {
    throw new TypeError("invalid_consent_key");
  }
  return value;
}

// Tuple encoding keeps punctuation in opaque IDs from crossing scope boundaries.
function appKey({ scope, appId }) {
  return JSON.stringify([validate(scope), validate(appId)]);
}

export function createProbeConsent({ read, write }) {
  function load() {
    const data = read();
    return data && typeof data === "object" && !Array.isArray(data) ? { ...data } : {};
  }

  function origins(data, key) {
    return Array.isArray(data[key]) ? data[key] : [];
  }

  function grant(input) {
    const key = appKey(input);
    const origin = validate(input.origin);
    const data = load();
    const list = origins(data, key);
    if (list.includes(origin)) return;
    data[key] = [...list, origin];
    write(data);
  }

  function has(input) {
    const key = appKey(input);
    const origin = validate(input.origin);
    return origins(load(), key).includes(origin);
  }

  function clearApp(input) {
    const key = appKey(input);
    const data = load();
    delete data[key];
    write(data);
  }

  function allowedToProbe(input) {
    if (input.isPrivate !== false) return has(input);
    appKey(input);
    validate(input.origin);
    return true;
  }

  return { grant, has, clearApp, allowedToProbe };
}
