// The one POSIX shell-quote primitive (ruling WB39): every word becomes exactly one argv word for sh,
// and a control character refuses the word instead of quoting it.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { execFileSync } = require("node:child_process");

const load = () => import(pathToFileURL(path.join(__dirname, "..", "native", "shellQuote.mjs")).href);
const skip = process.platform === "win32" && "sh is not on Windows";

/** The argv sh builds from `printf '%s\0' <word>`, split on NUL. */
function argvOf(word) {
  const out = execFileSync("sh", ["-c", `printf '%s\\0' ${word}`], { encoding: "utf8" });
  return out.split("\0").slice(0, -1);
}

describe("shellWord (WB39)", () => {
  it("quotes `;`, `'`, `$(x)`, spaces, globs and the empty string to one argv word", { skip }, async () => {
    const { shellWord } = await load();
    for (const text of ["build", "a;b", "it's", "'", "$(x)", "`id`", "a b", "*", "-x", "", "é ü", "\\", "'$(rm -rf ~)'"]) {
      assert.deepEqual(argvOf(shellWord(text)), [text], JSON.stringify(text));
    }
  });

  it("refuses LF, CR, NUL, any C0 and DEL", async () => {
    const { shellWord } = await load();
    for (const text of ["a\nb", "a\rb", "a\u0000", "\u001b[2J", "\t", "a\u007f"]) assert.equal(shellWord(text), null, JSON.stringify(text));
  });

  it("refuses a value that is not a string", async () => {
    const { shellWord } = await load();
    for (const value of [undefined, null, 7, ["a"], {}]) assert.equal(shellWord(value), null);
  });
});
