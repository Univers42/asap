// A local root with a package.json, served through the real API and sessions, for the Run panel
// tests (ADR 0109 U4). The box and the terminal are recorded instead of shown; each world owns its
// temp tree and removes it.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { post, ID_A } = require("./git-world.js");

const native = path.join(__dirname, "..", "..", "native");
const SCRIPTS = { prebuild: "echo pre", build: "echo built > out.txt", test: "echo tested" };

/** options: focused, platform, enabled, answer ({run, remember}), started, now, scripts. */
async function tasksWorld(t, options = {}) {
  const { createFsApi } = await import(pathToFileURL(path.join(native, "hostFsApi.mjs")).href);
  const { createFsSessions } = await import(pathToFileURL(path.join(native, "hostFsSessions.mjs")).href);
  const { createTaskOps } = await import(pathToFileURL(path.join(native, "hostFsTasks.mjs")).href);
  const scratch = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "tasks-world-")));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const dir = path.join(scratch, "proj");
  fs.mkdirSync(dir);
  const world = { dir, boxes: [], started: [], afterBox: [], clock: 0, focused: options.focused ?? true };
  world.write = (rel, text) => fs.writeFileSync(path.join(dir, rel), text);
  world.write("package.json", JSON.stringify({ scripts: options.scripts ?? SCRIPTS }));
  const roots = {
    list: async () => [],
    resolve: async (id) => (id === ID_A ? dir : null),
    describe: async (id) => (id === ID_A ? { id, label: "proj", path: dir } : null),
    access: async (id) => (id === ID_A ? { real: dir, allowEdits: false } : null),
    remove: async () => true,
  };
  const sessions = createFsSessions({
    roots, chooseFolder: async () => null, isFocused: () => world.focused, isLive: () => true, now: () => world.clock,
    tasks: (deps) => createTaskOps({
      ...deps, platform: options.platform ?? "linux", enabled: () => options.enabled ?? true,
      confirmRun: async (box) => { world.boxes.push(box); return options.answer ?? { run: true, remember: false }; },
      startTask: async (root, line, afterBox) => { world.started.push({ root, line }); world.afterBox.push(afterBox); return options.started ?? "opened"; },
    }),
  });
  const api = createFsApi({ sessions, frameOf: () => "7:3", log: () => {} });
  world.handle = (request) => api.handle(request);
  world.ask = async (body, postOptions) => {
    const response = await api.handle(post(body, postOptions));
    return { status: response.status, body: await response.json() };
  };
  world.session = (await world.ask({ op: "hello" })).body.session;
  world.op = async (body) => (await world.ask({ session: world.session, root: ID_A, ...body })).body;
  return world;
}

module.exports = { tasksWorld, ID_A };
