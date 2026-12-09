// Child for the F1 crash test: rewrites one page forever, each version a full self-checking body.
import { writePage } from "../../native/workspaceFs.mjs";
const [target] = process.argv.slice(2);
for (let n = 0; ; n++) {
  const body = `v${n} `.repeat(20000);
  writePage(target, `---\nid: "p1"\nn: ${n}\n---\n\n${body}\nEND ${body.length}\n`);
}
