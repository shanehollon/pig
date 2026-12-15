import fs from "node:fs";
import path from "node:path";
import { expandHome } from "./paths.js";
import type { PigConfig, PigPaths } from "./types.js";

/** Resolve links even when the final components do not exist yet. */
function realPath(value: string): string {
  try {
    return fs.realpathSync.native(value);
  } catch {
    const parent = path.dirname(value);
    return parent === value ? value : path.join(realPath(parent), path.basename(value));
  }
}

function contains(root: string, value: string): boolean {
  const relative = path.relative(root, value);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

/** Whether a writer in root could change what value refers to, including by replacing a link on the way. */
function controls(root: string, value: string): boolean {
  if (contains(root, realPath(value))) return true;
  const parent = path.dirname(value);
  return parent !== value && controls(root, parent);
}

/**
 * Refuse launches where guest code could change what the host trusts next time:
 * Pig's own state and configuration, or the target of a host path it shares.
 */
export function assertIsolated(config: PigConfig, paths: PigPaths): void {
  const hostPath = (value: string) => path.resolve(expandHome(value));
  const writable = [
    config.projectDir,
    ...config.mounts.filter((mount) => !mount.readonly).map((mount) => hostPath(mount.host)),
  ];
  const trusted = [paths.home, config.userConfigPath, config.envScript].filter((value) => value !== undefined);
  const shared = [config.piConfigDir, ...config.mounts.map((mount) => hostPath(mount.host))];

  for (const directory of writable) {
    const root = realPath(directory);
    for (const value of trusted) {
      if (controls(root, value)) {
        throw new Error(`Refusing to start: ${directory} is writable in the VM and would let guest code change ${value}. Run pig from a project directory, and keep Pig's files outside the workspace and writable mounts.`);
      }
    }
    for (const value of shared) {
      if (controls(root, value) && !contains(root, realPath(value))) {
        throw new Error(`Refusing to start: ${value} is a link that guest code can change through ${directory}, and it leads to ${realPath(value)}. Configure that path directly if you want to share it.`);
      }
    }
  }
}
