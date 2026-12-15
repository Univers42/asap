// A files API over one local root, for the host-action tests: `ask(body)` posts as the files frame and
// answers `{status, body}`. `roots` replaces the one-root fake when a test needs the real registry;
// `deps` adds createFsSessions deps (the save dialog of "Download a copy").
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const native = path.join(__dirname, "..", "..", "native");
const ID_A = "a".repeat(16);

function post(body, { initiator = "app://files", method = "POST" } = {}) {
  const init = { method, headers: { "content-type": "application/json" } };
  if (method !== "GET") init.body = JSON.stringify(body);
  const request = new Request("app://files/api/fs", init);
  Object.defineProperty(request, "initiatorOrigin", { value: initiator });
  return request;
}

async function localWorld(dir, preview, { roots, deps } = {}) {
  const { createFsApi } = await import(pathToFileURL(path.join(native, "hostFsApi.mjs")).href);
  const { createFsSessions } = await import(pathToFileURL(path.join(native, "hostFsSessions.mjs")).href);
  const oneRoot = { list: async () => [], resolve: async (id) => (id === ID_A ? dir : null), remove: async () => true };
  const host = { copyText: () => {}, reveal: () => {}, openTerminal: async () => true, ...(preview == null ? {} : { preview }) };
  const sessions = createFsSessions({ roots: roots || oneRoot, chooseFolder: async () => null, isFocused: () => true, isLive: () => true, host, ...deps });
  const api = createFsApi({ sessions, frameOf: () => "7:3", log: () => {} });
  const ask = async (body, options) => {
    const response = await api.handle(post(body, options));
    return { status: response.status, body: await response.json() };
  };
  return { ask, session: (await ask({ op: "hello" })).body.session };
}

module.exports = { ID_A, localWorld };
