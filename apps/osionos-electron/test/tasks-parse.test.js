// Task detection is a pure parse of the folder's own files (ADR 0109 U4, ruling WB37-WB39): ids are
// indexes, the typed line is built only from the parsed file, and anything the parse cannot type
// safely is listed as unsupported.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "tasks.mjs")).href);
const ROOT = "/home/u/proj";
const pkg = (scripts) => JSON.stringify({ scripts });
const detect = async (sources) => (await load()).detectTasks({ runner: "npm", rootReal: ROOT, ...sources });

describe("package.json scripts (WB37-WB39)", () => {
  it("lists every script in file order with the npm line and its pre/post bodies", async () => {
    const tasks = await detect({ packageJson: pkg({ prebuild: "echo pre", build: "echo built > out.txt", postbuild: "echo post", test: "node --test" }) });
    assert.deepEqual(tasks.map((task) => task.label), ["prebuild", "build", "postbuild", "test"]);
    const build = tasks[1];
    assert.equal(build.source, "npm");
    assert.equal(build.line, " npm run -- 'build'\n");
    assert.deepEqual(build.bodies, ["prebuild: echo pre", "build: echo built > out.txt", "postbuild: echo post"]);
  });

  it("picks pnpm and yarn by the runner the lockfile named", async () => {
    const { detectTasks } = await load();
    const packageJson = pkg({ build: "x" });
    assert.equal(detectTasks({ packageJson, runner: "pnpm", rootReal: ROOT })[0].line, " pnpm run 'build'\n");
    assert.equal(detectTasks({ packageJson, runner: "yarn", rootReal: ROOT })[0].line, " yarn run 'build'\n");
  });

  it("quotes hostile keys to one word and lists keys with a control character or a leading dash as unsupported", async () => {
    const tasks = await detect({ packageJson: pkg({ "a;b": "x", "it's": "x", "$(x)": "x", "a\nb": "x", "-v": "x", odd: 7 }) });
    const lineOf = (label) => tasks.find((task) => task.label === label).line;
    assert.equal(lineOf("a;b"), " npm run -- 'a;b'\n");
    assert.equal(lineOf("it's"), " npm run -- 'it'\\''s'\n");
    assert.equal(lineOf("$(x)"), " npm run -- '$(x)'\n");
    for (const label of ["a\nb", "-v", "odd"]) assert.equal(lineOf(label), null, JSON.stringify(label));
  });

  it("lists nothing from a package.json that is not JSON, has no scripts or is absent", async () => {
    for (const packageJson of ["{", "[]", "{}", JSON.stringify({ scripts: [] }), null]) assert.deepEqual(await detect({ packageJson }), []);
  });
});

describe("Makefile targets (WB37, WB39)", () => {
  it("lists `name:` targets once, skips special targets, assignments and recipe lines", async () => {
    const makefile = "CC := cc\nX:=1\n.PHONY: all\nall: build\n\techo hi: there\nbuild:\nall:\n%.o: %.c\nt-x.y_z::\n";
    const tasks = await detect({ makefile });
    assert.deepEqual(tasks.map((task) => [task.label, task.source, task.line]), [
      ["all", "make", " make -- 'all'\n"], ["build", "make", " make -- 'build'\n"], ["t-x.y_z", "make", " make -- 't-x.y_z'\n"],
    ]);
  });
});

describe(".vscode/tasks.json (WB37, WB39)", () => {
  const tasksJson = (tasks) => `// comment\n{ "version": "2.0.0", /* block */ "tasks": ${JSON.stringify(tasks)} }`;

  it("types a literal shell command and a process command with quoted args", async () => {
    const tasks = await detect({ tasksJson: tasksJson([
      { label: "lint", type: "shell", command: "eslint . // not a comment", group: "build", problemMatcher: [] },
      { label: "proc", type: "process", command: "node", args: ["a b", "${workspaceFolder}/x"] },
      { label: "sh", type: "shell", command: "ls ${workspaceFolder}" },
    ]) });
    assert.deepEqual(tasks.map((task) => [task.label, task.source, task.line]), [
      ["lint", "tasks.json", " eslint . // not a comment\n"],
      ["proc", "tasks.json", " 'node' 'a b' '/home/u/proj/x'\n"],
      ["sh", "tasks.json", " ls /home/u/proj\n"],
    ]);
  });

  it("lists as unsupported other variables, other keys, other types, control characters and long commands", async () => {
    const tasks = await detect({ tasksJson: tasksJson([
      { label: "var", type: "shell", command: "echo ${env:HOME}" },
      { label: "opts", type: "shell", command: "x", options: { cwd: "/" } },
      { label: "deps", type: "shell", command: "x", dependsOn: ["a"] },
      { label: "os", type: "shell", command: "x", linux: { command: "y" } },
      { label: "npm", type: "npm", script: "build" },
      { label: "lf", type: "shell", command: "a\nb" },
      { label: "objarg", type: "process", command: "x", args: [{ value: "y", quoting: "strong" }] },
      { label: "long", type: "shell", command: "x".repeat(5000) },
      { label: "nocmd", type: "shell" },
    ]) });
    for (const task of tasks) assert.equal(task.line, null, task.label);
    assert.equal(tasks.length, 9);
  });

  it("refuses ${workspaceFolder} in a shell line when the root has a shell-special character", async () => {
    const { detectTasks } = await load();
    const [task] = detectTasks({ runner: "npm", rootReal: "/home/u/a b;c", tasksJson: tasksJson([{ label: "sh", type: "shell", command: "ls ${workspaceFolder}" }]) });
    assert.equal(task.line, null);
  });

  it("lists nothing from a file that does not parse (trailing comma) or has no tasks array", async () => {
    for (const text of ['{"tasks":[{"label":"a","type":"shell","command":"x"},]}', "{}", "nope"]) assert.deepEqual(await detect({ tasksJson: text }), []);
  });
});

describe("the combined list and its hash (WB37)", () => {
  it("orders npm, then make, then tasks.json, and the hash follows every source and the runner", async () => {
    const { detectTasks, listHashOf } = await load();
    const sources = { packageJson: pkg({ a: "x" }), makefile: "m:\n", tasksJson: '{"tasks":[{"label":"t","type":"shell","command":"x"}]}', runner: "npm" };
    assert.deepEqual(detectTasks({ ...sources, rootReal: ROOT }).map((task) => task.source), ["npm", "make", "tasks.json"]);
    const hash = listHashOf(sources);
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.equal(listHashOf({ ...sources }), hash);
    for (const change of [{ packageJson: pkg({ b: "x" }) }, { makefile: null }, { tasksJson: "" }, { runner: "yarn" }]) {
      assert.notEqual(listHashOf({ ...sources, ...change }), hash, JSON.stringify(change));
    }
  });
});
