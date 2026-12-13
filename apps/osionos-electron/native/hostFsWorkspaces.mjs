// The folder-as-workspace half of app://files/api/fs (groot ADR 0100). A served folder becomes a
// workspace only after the owner's yes in main's own box, through the same one-box limiter as
// every other box (LF40); the folder view names the page a workspace file is (LF45); removing the
// folder detaches its workspace (LF46). In a workspace root the page store owns the .omd files,
// so the folder view takes no save of one, whatever the folder's edits allow (LF39).
import path from "node:path";
import { resolveInside } from "./workspaceFs.mjs";
import { fsFail } from "./.generated/hostfs/fs-errors.mjs";

// The registry's own refusals: an overlap with another workspace and the LF41 caps.
const READABLE = new Set(["EOVERLAP", "ETOOLARGE"]);
const isPageFile = (name) => /\.omd$/i.test(name);

// workspaces: the files edition's registry ({forRoot, attach, detachRoot, pageIdOf}), or null
// where the edition serves no workspaces; then both ops answer Unsupported.
export function createWorkspaceOps({ roots, workspaces, confirmWorkspace = async () => false, inOneBox }) {
  async function attachAfterYes(rootId) {
    const reason = await roots.workspaceRefusal(rootId);
    if (reason) return { error: "PermissionDenied", reason };
    const root = await roots.describe(rootId);
    if (!root) return { error: "PermissionDenied" };
    const asked = await inOneBox(() => confirmWorkspace({ label: root.label, path: root.path }));
    if (asked.refused) return { error: "Interrupted" };
    if (asked.answer !== true) return { ok: true, workspaceId: null };
    const attached = await workspaces.attach({ dir: root.path, name: path.basename(root.path), rootId });
    return { ok: true, workspaceId: attached.id };
  }

  async function asWorkspace(rootId) {
    if (!workspaces) return { error: "Unsupported" };
    try {
      const held = workspaces.forRoot(rootId);
      return held ? { ok: true, workspaceId: held.id } : await attachAfterYes(rootId);
    } catch (error) {
      if (READABLE.has(error?.code)) return { error: "PermissionDenied", reason: error.message };
      return { error: fsFail(error).wireCode };
    }
  }

  // Null for anything that is not a page of this root's workspace, a link or a path that leaves
  // the folder included: resolveInside refuses those, and the refusal is the answer. Only the
  // canonical rel the folder view lists is named, so "../notes/a.omd" is no page either.
  async function pageOf(rootId, rel) {
    const held = workspaces?.forRoot(rootId);
    if (!held || !isPageFile(rel)) return { pageId: null };
    const real = await roots.resolve(rootId);
    if (real === null || real !== held.settings.localFolder) return { pageId: null };
    let target;
    try { target = resolveInside(real, rel); } catch { return { pageId: null }; }
    const inside = path.relative(real, target).split(path.sep).join("/");
    return { pageId: inside === rel ? workspaces.pageIdOf(held.id, rel) : null };
  }

  /** Whether a save naming any of `names` (the rel, the file it lands on) must answer ReadOnly. */
  const refusesSave = (rootId, ...names) => Boolean(workspaces?.forRoot(rootId)) && names.some(isPageFile);

  const detachRoot = (rootId) => workspaces?.detachRoot(rootId) ?? [];

  return { asWorkspace, pageOf, refusesSave, detachRoot };
}
