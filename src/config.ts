import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandHome, imageSelector, resolvePaths } from "./paths.js";
import type {
  MountConfig,
  NetworkConfig,
  PigConfig,
  PigConfigFile,
  SecretConfig,
  TcpConfig,
} from "./types.js";

export const DEFAULT_ALLOWED_HOSTS = [
  "api.anthropic.com",
  "api.openai.com",
  "auth.openai.com",
  "chatgpt.com",
  "generativelanguage.googleapis.com",
  "pi.dev",
  "registry.npmjs.org",
  "github.com",
  "api.github.com",
  "*.githubusercontent.com",
  "services.gradle.org",
  "plugins.gradle.org",
  "plugins-artifacts.gradle.org",
  "repo.maven.apache.org",
  "repo1.maven.org",
  "maven.pkg.jetbrains.space",
  "packages.confluent.io",
] as const;

const DEFAULT_SECRETS: Record<string, SecretConfig> = {};

function readConfigFile(filePath: string): PigConfigFile | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const raw: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (raw === null || Array.isArray(raw) || typeof raw !== "object") {
    throw new Error(`Configuration must be a JSON object: ${filePath}`);
  }
  return raw as PigConfigFile;
}

export function findProjectConfig(startDir: string): string | undefined {
  let current = path.resolve(startDir);
  const home = path.resolve(os.homedir());
  while (true) {
    const candidate = path.join(current, ".pig.json");
    if (fs.existsSync(candidate)) return candidate;
    if (current === home || current === path.dirname(current)) return undefined;
    current = path.dirname(current);
  }
}

function mergeUnique<T>(left: T[], right: T[]): T[] {
  return [...new Set([...left, ...right])];
}

function mergeNetwork(base: NetworkConfig, value?: Partial<NetworkConfig>): NetworkConfig {
  if (!value) return base;
  return {
    allowAll: value.allowAll ?? base.allowAll,
    allowedHosts: value.allowedHosts
      ? mergeUnique(base.allowedHosts, value.allowedHosts)
      : base.allowedHosts,
    allowedInternalHosts: value.allowedInternalHosts
      ? mergeUnique(base.allowedInternalHosts, value.allowedInternalHosts)
      : base.allowedInternalHosts,
  };
}

function expandsNetwork(base: NetworkConfig, requested?: Partial<NetworkConfig>): boolean {
  if (!requested || base.allowAll) return false;
  const allowed = [...base.allowedHosts, ...base.allowedInternalHosts].map((host) => host.trim().toLowerCase());
  if (allowed.includes("*")) return false;
  if (requested.allowAll) return true;
  // Gondolin treats only '*' as a wildcard. Match against host-approved patterns.
  const patterns = allowed.map((host) => {
    const escaped = host.replace(/[.+?^$(){}|[\]\\]/g, "\\$&").replaceAll("*", ".*");
    return new RegExp("^" + escaped + "$");
  });
  return (requested.allowedHosts ?? []).some((host) =>
    !patterns.some((pattern) => pattern.test(host.trim().toLowerCase())));
}

function mergeMounts(base: MountConfig[], value?: MountConfig[]): MountConfig[] {
  if (!value) return base;
  const byGuest = new Map(base.map((mount) => [mount.guest, mount]));
  for (const mount of value) byGuest.set(mount.guest, mount);
  return [...byGuest.values()];
}

function mergeTcp(base: TcpConfig, value?: Partial<TcpConfig>): TcpConfig {
  if (!value?.hosts) return base;
  return { hosts: { ...base.hosts, ...value.hosts } };
}

function resolveConfigPath(value: string, configPath: string): string {
  const expanded = expandHome(value);
  return path.resolve(path.isAbsolute(expanded) ? expanded : path.join(path.dirname(configPath), expanded));
}

function applyConfig(base: PigConfig, value: PigConfigFile | undefined, configPath: string): PigConfig {
  if (!value) return base;
  const merged: PigConfig = {
    ...base,
    image: value.image === undefined ? base.image : imageSelector(value.image, path.dirname(configPath)),
    memory: value.memory ?? base.memory,
    cpus: value.cpus ?? base.cpus,
    piConfigDir: value.piConfigDir ? path.resolve(expandHome(value.piConfigDir)) : base.piConfigDir,
    piExcludedPaths: value.piExcludedPaths
      ? mergeUnique(base.piExcludedPaths, value.piExcludedPaths)
      : base.piExcludedPaths,
    network: mergeNetwork(base.network, value.network),
    tcp: mergeTcp(base.tcp, value.tcp),
    secrets: { ...base.secrets, ...value.secrets },
    mounts: mergeMounts(base.mounts, value.mounts),
  };
  if (value.envScript !== undefined) merged.envScript = resolveConfigPath(value.envScript, configPath);
  return merged;
}

export function loadConfig(projectDir = process.cwd()): PigConfig {
  const resolvedProjectDir = path.resolve(projectDir);
  const paths = resolvePaths(resolvedProjectDir);
  const userConfigPath = paths.configFile;
  const projectConfigPath = findProjectConfig(resolvedProjectDir);
  let config: PigConfig = {
    image: "pig-jvm:latest",
    memory: "3G",
    cpus: 4,
    piConfigDir: path.join(os.homedir(), ".pi", "agent"),
    piExcludedPaths: ["extensions/gondolin"],
    network: {
      allowAll: false,
      allowedHosts: [...DEFAULT_ALLOWED_HOSTS],
      allowedInternalHosts: [],
    },
    tcp: { hosts: {} },
    secrets: { ...DEFAULT_SECRETS },
    mounts: [],
    projectDir: resolvedProjectDir,
  };
  const userConfig = readConfigFile(userConfigPath);
  config = applyConfig(config, userConfig, userConfigPath);
  if (projectConfigPath) {
    const projectConfig = readConfigFile(projectConfigPath);
    if (projectConfig?.trustedProjects !== undefined) {
      throw new Error(`trustedProjects may only be set in the user configuration: ${userConfigPath}`);
    }
    if (projectConfig?.envScript !== undefined) {
      throw new Error(`envScript may only be set in the user configuration: ${userConfigPath}`);
    }
    if (projectConfig?.network?.allowedInternalHosts !== undefined) {
      throw new Error(`network.allowedInternalHosts may only be set in the user configuration: ${userConfigPath}`);
    }
    if (projectConfig?.tcp !== undefined) {
      throw new Error(`tcp may only be set in the user configuration: ${userConfigPath}`);
    }
    const merged = applyConfig(config, projectConfig, projectConfigPath);
    const requiresTrust = projectConfig?.mounts?.length
      || Object.keys(projectConfig?.secrets ?? {}).length
      || projectConfig?.piConfigDir
      || (projectConfig?.image !== undefined && path.isAbsolute(merged.image))
      || expandsNetwork(config.network, projectConfig?.network);
    if (requiresTrust) {
      const directory = fs.realpathSync(path.dirname(projectConfigPath));
      const trusted = userConfig?.trustedProjects?.some((entry) => {
        const trustedPath = resolveConfigPath(entry, userConfigPath);
        return fs.existsSync(trustedPath) && fs.realpathSync(trustedPath) === directory;
      });
      if (!trusted) {
        throw new Error(`Project mounts, secrets, piConfigDir, local images, and expanded HTTP access require trust. Add ${JSON.stringify(directory)} to trustedProjects in ${userConfigPath}.`);
      }
    }
    config = merged;
  }
  if (fs.existsSync(userConfigPath)) config.userConfigPath = userConfigPath;
  if (projectConfigPath) config.projectConfigPath = projectConfigPath;
  validateConfig(config);
  return config;
}

function validateConfig(config: PigConfig): void {
  if (!/^\d+[KMGTP]?$/i.test(config.memory)) {
    throw new Error(`Invalid memory value: ${config.memory}`);
  }
  if (!Number.isInteger(config.cpus) || config.cpus < 1) {
    throw new Error(`cpus must be a positive integer, got: ${config.cpus}`);
  }
  for (const mount of config.mounts) {
    if (!path.posix.isAbsolute(mount.guest)) {
      throw new Error(`Guest mount path must be absolute: ${mount.guest}`);
    }
  }
  for (const excludedPath of config.piExcludedPaths) {
    if (path.posix.isAbsolute(excludedPath) || excludedPath.split("/").includes("..")) {
      throw new Error(`Pi excluded path must be relative to the agent directory: ${excludedPath}`);
    }
  }
  for (const [guest, host] of Object.entries(config.tcp.hosts)) {
    if (guest.trim().length === 0 || host.trim().length === 0) {
      throw new Error("tcp.hosts entries must map a non-empty guest host to a non-empty host target");
    }
  }
}
