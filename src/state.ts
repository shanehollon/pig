import fs from "node:fs";
import path from "node:path";
import type { PigPaths } from "./types.js";

export function ensureState(paths: PigPaths): void {
  for (const dir of [
    paths.home,
    path.join(paths.piProjectDir, "bin"),
    path.join(paths.piProjectDir, "tmp"),
    paths.imagesDir,
    paths.checkpointsDir,
    paths.runtimeDir,
    paths.sslDir,
    paths.gradleDir,
    paths.sessionsDir,
    paths.tmpDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  fs.chmodSync(paths.sslDir, 0o700);
  // Gondolin writes the key in place. Set its mode before either creation or reuse.
  const flags = fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW;
  const key = fs.openSync(path.join(paths.sslDir, "ca.key"), flags, 0o600);
  try {
    fs.fchmodSync(key, 0o600);
  } finally {
    fs.closeSync(key);
  }
}
