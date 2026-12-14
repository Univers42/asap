"use strict";
// TMPDIR's own ancestors on the build machine are group-writable (scratch and tmp are 0775, measured
// 2026-12-14), so a strict MW6 chain from "/" refuses every real-server test folder. A test wraps its
// client so the folders strictly ABOVE its own mkdtemp base read without the 0o022 bits; the base and
// everything in it are reported as the server sent them, so every case a test builds is real.

const isAbove = (dir, base) => base !== dir && base.startsWith(dir === "/" ? "/" : `${dir}/`);

function trustedAbove(client, base) {
  return {
    ...client,
    async inspect(path) {
      const node = await client.inspect(path);
      return isAbove(path, base) && node.mode !== null ? { ...node, mode: node.mode & ~0o022 } : node;
    },
  };
}

module.exports = { trustedAbove };
