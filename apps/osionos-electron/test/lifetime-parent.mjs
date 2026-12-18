// Stands in for ASAP's main process in router-lifetime.test.js: it starts the real router child
// (argv[2] binary, argv[3] data dir), then a second child, prints that child's pid and waits to be killed.
import { spawn } from "node:child_process";
import { createRouterChild } from "../native/routerChild.mjs";

const [binary, dataDir] = process.argv.slice(2);
const router = createRouterChild({ binary, dataDir, readyTimeoutMs: 5000 });
await router.setMounts([{ id: "m", engine: "sqlite", dsn: "x" }]);
const second = spawn("sleep", ["60"], { stdio: "ignore" });
console.log(JSON.stringify({ second: second.pid }));
setInterval(() => {}, 60000);
