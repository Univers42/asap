// Caveat: SFTP rename checks the folder only. VS Code's owner and owner-bit rule
// cannot see the server's group permissions, ACLs or immutable flags.
export function remoteRefusal({ uid, mode }, linkUid) {
  if (uid == null || uid !== linkUid) return { code: "ReadOnly", why: "not-yours" };
  if (mode == null || (mode & 0o200) === 0) return { code: "PermissionDenied", why: "os" };
  return null;
}
