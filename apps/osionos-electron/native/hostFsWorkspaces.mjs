// The folder-as-workspace half of app://files/api/fs (groot ADR 0100). A served folder becomes a
// workspace only after the owner's yes in main's own box, through the same one-box limiter as
// every other box (LF40); the folder view names the page a workspace file is (LF45); removing the
// folder detaches its workspace (LF46). In a workspace root the page store owns the .omd files,
// so the folder view takes no save of one, whatever the folder's edits allow (LF39).
import path from "node:path";
import { resolveInside } from "./workspaceFs.mjs";

// Why a folder did not become a workspace, in the few words the folder view shows. hostRoots'
// overlap reasons and the registry's EOVERLAP are LF39; ETOOLARGE is LF41; a refused box is the
// LF40 limiter; anything else (a gone root, a system or home folder, a root inside another root,
// an fs error, an edition with no workspaces) is unavailable.
const OVERLAP_REASONS = new Set(["a workspace", "ASAP's own folder"]);
const REGISTRY_REFUSALS = { EOVERLAP: "overlap", ETOOLARGE: "too_large" };
const notAttached = (refused, extra = {}) => ({ ok: true, workspaceId: null, refused, ...extra });
const isPageFile = (name) => /\.omd$/i.test(name);

// workspaces: the files edition's registry ({forRoot, attach, detachRoot, pageIdOf}), or null
// where the edition serves no workspaces; then asWorkspace answers unavailable. broadcast tells
// every session the roots changed, so each folder view marks the new workspace.
export function createWorkspaceOps({ roots, workspaces, confirmWorkspace = async () => false, inOneBox, broadcast = () => {} }) {
  async function attachAfterYes(rootId) {
    const reason = await roots.workspaceRefusal(rootId);
    if (reason) return notAttached(OVERLAP_REASONS.has(reason) ? "overlap" : "unavailable");
    const root = await roots.describe(rootId);
    if (!root) return notAttached("unavailable");
    const asked = await inOneBox(() => confirmWorkspace({ label: root.label, path: root.path }));
    if (asked.refused) return notAttached("busy");
    if (asked.answer !== true) return notAttached("declined");
    const attached = await workspaces.attach({ dir: root.path, name: path.basename(root.path), rootId });
    broadcast({ op: "roots" });
    return { ok: true, workspaceId: attached.id };
  }

  // LF41 wants the count in the refusal, so too_large carries the registry's counts.
  async function asWorkspace(rootId) {
    if (!workspaces) return notAttached("unavailable");
    try {
      const held = workspaces.forRoot(rootId);
      return held ? { ok: true, workspaceId: held.id } : await attachAfterYes(rootId);
    } catch (error) {
      const refused = REGISTRY_REFUSALS[error?.code] ?? "unavailable";
      return notAttached(refused, refused === "too_large" ? { counts: error.counts } : {});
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

  /** The roots list with `workspace: true` on each root a workspace is attached from; no key otherwise. */
  const markWorkspaces = (list) => list.map((root) => (workspaces?.forRoot(root.id) ? { ...root, workspace: true } : root));

  return { asWorkspace, pageOf, refusesSave, detachRoot, markWorkspaces };
}
