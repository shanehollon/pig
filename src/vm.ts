import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import {
  createHttpHooks,
  RealFSProvider,
  ReadonlyProvider,
  VM,
  type DebugComponent,
  type SecretDefinition,
  type VirtualProvider,
} from "@earendil-works/gondolin";
import { loadHostEnvironment } from "./environment.js";
import { buildJvmImage, resolvePigImage } from "./image.js";
import { assertIsolated } from "./isolation.js";
import { piAgentMounts } from "./pi-agent.js";
import { expandHome } from "./paths.js";
import { requestPiRebuild } from "./pi.js";
import { detectHostPiVersion, imagePiVersion } from "./pi-version.js";
import { rootOwnedProvider } from "./provider.js";
import { ensureState } from "./state.js";
import { buildLocalTcpProxyScript, prepareTcpForwarding, type LocalTcpProxy } from "./tcp.js";
import type { PigConfig, PigPaths } from "./types.js";

export interface RuntimeOverrides {
  memory?: string;
  cpus?: number;
  image?: string;
  debug?: boolean;
}

function debugLogger(enabled: boolean): ((component: DebugComponent, message: string) => void) | null {
  if (!enabled) return null;
  return (component, message) => process.stderr.write(`[gondolin:${component}] ${message}\n`);
}

function buildSecrets(config: PigConfig, environment: NodeJS.ProcessEnv): Record<string, SecretDefinition> {
  const secrets: Record<string, SecretDefinition> = {};
  for (const [guestName, secret] of Object.entries(config.secrets)) {
    const value = environment[secret.env];
    if (value !== undefined) secrets[guestName] = { value, hosts: secret.hosts };
  }
  return secrets;
}

function createProvider(hostPath: string, readonly: boolean): VirtualProvider {
  const provider = rootOwnedProvider(new RealFSProvider(path.resolve(expandHome(hostPath))));
  return readonly ? new ReadonlyProvider(provider) : provider;
}

function buildMounts(config: PigConfig, paths: PigPaths): Record<string, VirtualProvider> {
  const mounts: Record<string, VirtualProvider> = {
    "/workspace": rootOwnedProvider(new RealFSProvider(config.projectDir)),
    ...piAgentMounts(config, paths),
    "/opt/pig/pi-agent/bin": rootOwnedProvider(new RealFSProvider(path.join(paths.piProjectDir, "bin"))),
    "/opt/pig/pi-agent/tmp": rootOwnedProvider(new RealFSProvider(path.join(paths.piProjectDir, "tmp"))),
    "/opt/pig/pi-agent/sessions": rootOwnedProvider(new RealFSProvider(paths.sessionsDir)),
    "/pig/gradle": rootOwnedProvider(new RealFSProvider(paths.gradleDir)),
    "/pig/sessions": rootOwnedProvider(new RealFSProvider(paths.sessionsDir)),
  };
  const globalSkills = path.join(os.homedir(), ".agents", "skills");
  if (fs.existsSync(globalSkills)) {
    mounts["/root/.agents/skills"] = new ReadonlyProvider(rootOwnedProvider(new RealFSProvider(globalSkills)));
  }
  for (const mount of config.mounts) {
    const hostPath = path.resolve(expandHome(mount.host));
    if (!fs.existsSync(hostPath)) throw new Error(`Configured mount does not exist: ${hostPath}`);
    mounts[mount.guest] = createProvider(hostPath, mount.readonly ?? false);
  }
  return mounts;
}

async function trustMitmCertificate(vm: VM): Promise<void> {
  const script = [
    "set -eu",
    "for java_home in /opt/java/openjdk /usr/lib/jvm/temurin-25-jdk; do",
    "  if [ ! -x \"$java_home/bin/keytool\" ] || [ ! -f \"$java_home/lib/security/cacerts\" ]; then continue; fi",
    "  \"$java_home/bin/keytool\" -importcert -noprompt -alias gondolin-mitm \\",
    "    -file /etc/gondolin/mitm/ca.crt \\",
    "    -keystore \"$java_home/lib/security/cacerts\" -storepass changeit >/dev/null",
    "done",
  ].join("\n");
  const result = await vm.exec(["/bin/sh", "-c", script]);
  if (!result.ok) throw new Error(`Failed to configure Java TLS trust: ${result.stderr.trim()}`);
}

async function startLocalTcpProxies(vm: VM, proxies: LocalTcpProxy[]): Promise<void> {
  if (proxies.length === 0) return;
  const proc = vm.exec(["/usr/local/bin/node", "-e", buildLocalTcpProxyScript(proxies)], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = proc.stdout;
  const stderr = proc.stderr;
  if (!stdout || !stderr) throw new Error("Failed to capture local TCP proxy output");

  let stderrText = "";
  stderr.on("data", (chunk: Buffer | string) => {
    stderrText += chunk.toString();
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Timed out starting local TCP proxies")), 10_000);
    stdout.once("data", (chunk: Buffer | string) => {
      clearTimeout(timer);
      if (chunk.toString().includes("READY")) resolve();
      else reject(new Error(`Unexpected local TCP proxy output: ${chunk.toString().trim()}`));
    });
    void proc.result.then((result) => {
      clearTimeout(timer);
      reject(new Error(`Local TCP proxy exited with code ${result.exitCode}: ${stderrText.trim()}`));
    }, reject);
  });
}

async function createVm(
  config: PigConfig,
  paths: PigPaths,
  overrides: RuntimeOverrides,
  tcpHosts: Record<string, string>,
  assetDir: string,
): Promise<VM> {
  const hostEnvironment = loadHostEnvironment(config);
  const { httpHooks, env: secretEnv } = createHttpHooks({
    ...(config.network.allowAll ? {} : { allowedHosts: config.network.allowedHosts }),
    allowedInternalHosts: config.network.allowedInternalHosts,
    secrets: buildSecrets(config, hostEnvironment),
  });
  const tcpOptions = Object.keys(tcpHosts).length === 0
    ? {}
    : {
        dns: { mode: "synthetic" as const, syntheticHostMapping: "per-host" as const },
        tcp: { hosts: tcpHosts },
      };

  return VM.create({
    sandbox: {
      imagePath: assetDir,
      console: "none",
      mitmCertDir: paths.sslDir,
    },
    memory: overrides.memory ?? config.memory,
    cpus: overrides.cpus ?? config.cpus,
    httpHooks,
    ...tcpOptions,
    env: {
      ...secretEnv,
      HOME: "/root",
      PATH: "/opt/java/openjdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      JAVA_HOME: "/opt/java/openjdk",
      JAVA_25_HOME: "/usr/lib/jvm/temurin-25-jdk",
      LANG: "C.UTF-8",
      PI_CODING_AGENT_DIR: "/opt/pig/pi-agent",
      PI_CODING_AGENT_SESSION_DIR: "/pig/sessions",
      GRADLE_USER_HOME: "/pig/gradle",
      PIG_VM: "1",
    },
    vfs: { mounts: buildMounts(config, paths) },
    sessionLabel: `pig ${path.basename(config.projectDir)}`,
    startTimeoutMs: 0,
    debugLog: debugLogger(overrides.debug ?? false),
  });
}

async function withVm<T>(
  config: PigConfig,
  paths: PigPaths,
  overrides: RuntimeOverrides,
  action: (vm: VM) => Promise<T>,
  checkPiVersion = false,
): Promise<T> {
  assertIsolated(config, paths);
  const reference = overrides.image ?? config.image;
  const image = resolvePigImage(reference);
  if (!image) throw new Error(`Image ${reference} is not built for this machine. Run: pig image build`);
  ensureState(paths);
  const tcpForwarding = await prepareTcpForwarding(config.tcp);
  let vm: VM | undefined;
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await vm?.close().catch(() => undefined);
    await tcpForwarding.close().catch(() => undefined);
  };
  const onInterrupt = () => void close().finally(() => process.exit(130));
  const onTerminate = () => void close().finally(() => process.exit(143));
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onTerminate);
  try {
    vm = await createVm(config, paths, overrides, tcpForwarding.hosts, image.assetDir);
    const version = checkPiVersion ? detectHostPiVersion() : undefined;
    if (version) {
      const rebuild = await requestPiRebuild(
        paths, reference, image.source === "ref" ? image.buildId : undefined, version, await imagePiVersion(vm),
      );
      if (rebuild) {
        await vm.close();
        vm = undefined;
        const built = await buildJvmImage(paths, rebuild);
        vm = await createVm(config, paths, overrides, tcpForwarding.hosts, path.resolve(built.assetDir));
      }
    }
    await trustMitmCertificate(vm);
    await startLocalTcpProxies(vm, tcpForwarding.localProxies);
    return await action(vm);
  } finally {
    await close();
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onTerminate);
  }
}

export async function runPi(
  config: PigConfig,
  paths: PigPaths,
  piArgs: string[],
  overrides: RuntimeOverrides,
): Promise<number> {
  const command = ["/usr/local/bin/pi", "--session-dir", "/pig/sessions", ...piArgs];
  return withVm(config, paths, overrides, async (vm) => {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      return (await vm.shell({
        command,
        cwd: "/workspace",
        env: { TERM: process.env.TERM ?? "xterm-256color" },
        attach: true,
      })).exitCode;
    }
    return execInWorkspace(vm, command, !process.stdin.isTTY);
  }, true);
}

export async function runShell(
  config: PigConfig,
  paths: PigPaths,
  overrides: RuntimeOverrides,
): Promise<number> {
  return withVm(config, paths, overrides, async (vm) => {
    const proc = vm.shell({
      command: ["/bin/bash", "-lc", "cd /workspace && exec /bin/bash"],
      env: { TERM: process.env.TERM ?? "xterm-256color" },
      attach: true,
    });
    return (await proc).exitCode;
  });
}

export async function runCommand(
  config: PigConfig,
  paths: PigPaths,
  command: string[],
  overrides: RuntimeOverrides,
): Promise<number> {
  return withVm(config, paths, overrides, (vm) => execInWorkspace(vm, command));
}

async function execInWorkspace(vm: VM, command: string[], forwardInput = true): Promise<number> {
  const stdin = forwardInput ? process.stdin.pipe(new PassThrough()) : undefined;
  try {
    const result = await vm.exec(command, {
      cwd: "/workspace",
      env: { TERM: process.env.TERM ?? "xterm-256color" },
      ...(stdin && { stdin }),
      stdout: process.stdout,
      stderr: process.stderr,
    });
    return result.exitCode;
  } finally {
    if (stdin) {
      process.stdin.unpipe(stdin);
      stdin.destroy();
    }
  }
}
