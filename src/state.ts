import fs from "node:fs";
import path from "node:path";
import type { PigConfig, PigPaths } from "./types.js";

export function ensureState(paths: PigPaths, config: PigConfig): void {
  for (const dir of [
    paths.home,
    config.piConfigDir,
    paths.piPlatformDir,
    path.join(paths.piPlatformDir, "bin"),
    path.join(paths.piPlatformDir, "tmp"),
    paths.imagesDir,
    paths.checkpointsDir,
    paths.runtimeDir,
    paths.sslDir,
    paths.gradleDir,
    paths.sessionsDir,
    paths.tmpDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
