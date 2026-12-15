import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  createShadowPathPredicate,
  ReadonlyProvider,
  RealFSProvider,
  ShadowProvider,
  type VirtualProvider,
} from "@earendil-works/gondolin";
import { projectId } from "./paths.js";
import { rootOwnedProvider } from "./provider.js";
import type { PigConfig, PigPaths } from "./types.js";

const GUEST_AGENT = "/opt/pig/pi-agent";

// Stage outside the guest mount. Rename replaces a guest-created symlink safely.
function replaceFile(profile: string, target: string, write: (file: string) => void): void {
  const temporary = path.join(profile, randomUUID());
  write(temporary);
  fs.renameSync(temporary, target);
}

export function piAgentMounts(config: PigConfig, paths: PigPaths): Record<string, VirtualProvider> {
  const profile = path.join(paths.piProjectDir, "profiles", projectId(config.piConfigDir));
  const agent = path.join(profile, "agent");
  fs.mkdirSync(agent, { recursive: true, mode: 0o700 });
  const manifest = path.join(profile, "host-files.json");
  const previous: Record<string, string> = fs.existsSync(manifest)
    ? JSON.parse(fs.readFileSync(manifest, "utf8")) : {};
  const current: Record<string, string> = Object.create(null);
  const excluded = createShadowPathPredicate(config.piExcludedPaths);
  const mounts: Record<string, VirtualProvider> = {
    [GUEST_AGENT]: new ShadowProvider(rootOwnedProvider(new RealFSProvider(agent)), { shouldShadow: excluded }),
  };
  const skipped: string[] = [];
  const entries = fs.existsSync(config.piConfigDir) ? fs.readdirSync(config.piConfigDir, { withFileTypes: true }) : [];
  for (const entry of entries) {
    const name = entry.name;
    if (["bin", "tmp", "sessions"].includes(name) || name.endsWith(".lock")) continue;
    const source = path.join(config.piConfigDir, name);
    if (entry.isDirectory()) {
      if (excluded({ op: "stat", path: "/" + name })) continue;
      mounts[path.posix.join(GUEST_AGENT, name)] = new ShadowProvider(
        new ReadonlyProvider(rootOwnedProvider(new RealFSProvider(source))),
        { shouldShadow: (ctx) => excluded({ ...ctx, path: path.posix.join(name, ctx.path) }) },
      );
    } else if (entry.isSymbolicLink()) {
      const target = path.resolve(config.piConfigDir, fs.readlinkSync(source));
      const relative = path.relative(config.piConfigDir, target);
      if (!relative || relative === ".." || relative.startsWith("../")) {
        if (!excluded({ op: "stat", path: "/" + name })) skipped.push(name);
        continue;
      }
      current[name] = `link:${relative}`;
      if (previous[name] !== current[name]) {
        replaceFile(profile, path.join(agent, name), (file) => fs.symlinkSync(relative, file));
      }
    } else if (entry.isFile()) {
      const contents = fs.readFileSync(source);
      const digest = createHash("sha256").update(contents).digest("hex");
      current[name] = digest;
      // Preserve Pig's edits (including OAuth refreshes) until the host file changes.
      if (previous[name] !== digest) {
        replaceFile(profile, path.join(agent, name), (file) => fs.writeFileSync(file, contents, { mode: 0o600, flag: "wx" }));
      }
    }
  }
  if (skipped.length > 0) {
    process.stderr.write(`[pig] Not shared with the VM because they link outside ${config.piConfigDir}: ${skipped.join(", ")}. Add them to piExcludedPaths to hide this message.\n`);
  }
  for (const name of Object.keys(previous)) {
    if (!(name in current)) fs.rmSync(path.join(agent, name), { force: true });
  }
  if (JSON.stringify(previous) !== JSON.stringify(current)) {
    replaceFile(profile, manifest, (file) => fs.writeFileSync(file, JSON.stringify(current), { mode: 0o600, flag: "wx" }));
  }
  return mounts;
}
