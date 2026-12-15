import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { Architecture, PigPaths } from "./types.js";

export function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
  return value;
}

/** Bare image names are store references. Directory selectors must be explicit. */
export function imageSelector(value: string, directory = process.cwd()): string {
  const selector = expandHome(value.trim());
  return /^(?:\/|\.{1,2}(?:\/|$))/.test(selector) ? path.resolve(directory, selector) : selector;
}

export function pigHome(): string {
  return path.resolve(expandHome(process.env.PIG_HOME || "~/.pig"));
}

export function projectId(projectDir: string): string {
  const name = path.basename(projectDir).replace(/[^a-zA-Z0-9._-]+/g, "-") || "workspace";
  const hash = createHash("sha256").update(path.resolve(projectDir)).digest("hex").slice(0, 12);
  return `${name}-${hash}`;
}

export function resolvePaths(projectDir: string): PigPaths {
  const home = pigHome();
  const id = projectId(projectDir);
  return {
    home,
    configFile: path.join(home, "config.json"),
    piProjectDir: path.join(home, "pi", "projects", id),
    imagesDir: path.join(home, "images"),
    checkpointsDir: path.join(home, "checkpoints"),
    runtimeDir: path.join(home, "runtime"),
    sslDir: path.join(home, "ssl"),
    gradleDir: path.join(home, "cache", "gradle", id),
    sessionsDir: path.join(home, "sessions", id),
    tmpDir: path.join(home, "tmp"),
  };
}

export function hostArchitecture(): Architecture {
  if (process.arch === "arm64") return "aarch64";
  if (process.arch === "x64") return "x86_64";
  throw new Error(`Unsupported host architecture: ${process.arch}`);
}

export function ociPlatform(architecture: Architecture): string {
  return architecture === "aarch64" ? "linux/arm64" : "linux/amd64";
}
