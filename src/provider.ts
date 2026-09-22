import { SandboxVfsProvider, type VfsHookContext, type VirtualProvider } from "@earendil-works/gondolin";

function normalizeOwnership(context: VfsHookContext): void {
  if (context.op !== "stat" && context.op !== "lstat") return;
  if (!context.result || typeof context.result !== "object") return;

  Object.assign(context.result, { uid: 0, gid: 0 });
}

/**
 * Present host-backed files as root-owned inside the VM.
 *
 * Gondolin performs host filesystem operations as the host user, so this only
 * changes the metadata reported to the guest. It keeps ownership consistent
 * with the root processes that access the mounts inside the VM.
 */
export function rootOwnedProvider(provider: VirtualProvider): VirtualProvider {
  // Gondolin's HookedHandle declaration is narrower than VirtualFileHandle
  // under exactOptionalPropertyTypes, although it implements the same runtime API.
  return new SandboxVfsProvider(provider, { after: normalizeOwnership }) as unknown as VirtualProvider;
}
