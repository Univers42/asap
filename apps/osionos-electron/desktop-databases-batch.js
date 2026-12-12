// Attaching many SQLite files at once (ruling attach-folder AF2, AF3, AF11): one router restart
// with all of them, each probed on its own, a second restart only when some would not open.
const PROBES_AT_ONCE = 4;

// Runs work(item) for every item, at most `width` at a time; answers in the items' order.
async function inParallel(items, width, work) {
  const answers = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next++;
      answers[i] = await work(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, lane));
  return answers;
}

// The router is put back on `current` before the error leaves, so a batch that cannot start
// never costs the owner the databases that were already open.
async function restartOr(router, mounts, current) {
  try { await router.setMounts(mounts); } catch (error) {
    await router.setMounts(current).catch(() => {});
    throw Object.assign(new Error(`ASAP's database router would not start with these files: ${error.message}`), { status: 503 });
  }
}

// {opened, refused}: the mounts the router could introspect, and those it could not.
// A probe that throws or times out refuses only its own file.
async function openBatch(router, current, mounts) {
  await restartOr(router, [...current, ...mounts], current);
  const results = await inParallel(mounts, PROBES_AT_ONCE, (mount) => router.probeMount(mount.id).catch(() => ({ ok: false })));
  const opened = mounts.filter((_, i) => results[i].ok);
  const refused = mounts.filter((_, i) => !results[i].ok);
  if (refused.length > 0) await restartOr(router, [...current, ...opened], current);
  return { opened, refused };
}

module.exports = { openBatch };
