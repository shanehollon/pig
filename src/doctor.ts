import fs from "node:fs";
import path from "node:path";
import { resolvePigImage } from "./image.js";
import { hostArchitecture } from "./paths.js";
import { capture, commandExists } from "./process.js";
import type { PigConfig, PigPaths } from "./types.js";

interface Check {
  label: string;
  ok: boolean;
  detail: string;
  required: boolean;
}

function commandCheck(label: string, command: string, required = true): Check {
  const ok = commandExists(command);
  return {
    label,
    ok,
    detail: ok ? command : `${command} not found`,
    required,
  };
}

export function doctor(config: PigConfig, paths: PigPaths): number {
  const architecture = hostArchitecture();
  const qemu = architecture === "aarch64" ? "qemu-system-aarch64" : "qemu-system-x86_64";
  const mke2fsCandidates = [
    "mke2fs",
    "/opt/homebrew/opt/e2fsprogs/sbin/mke2fs",
    "/usr/local/opt/e2fsprogs/sbin/mke2fs",
  ];
  const mke2fs = mke2fsCandidates.find((candidate) => candidate.includes("/") ? fs.existsSync(candidate) : commandExists(candidate));
  const docker = capture("docker", ["version", "--format", "{{.Server.Version}}"]).status === 0;
  const image = resolvePigImage(config.image);
  const [nodeMajor = 0, nodeMinor = 0] = process.versions.node.split(".").map(Number);
  const nodeOk = nodeMajor > 23 || (nodeMajor === 23 && nodeMinor >= 6);
  const checks: Check[] = [
    commandCheck("QEMU", qemu),
    commandCheck("qemu-img", "qemu-img"),
    commandCheck("cpio", "cpio", false),
    commandCheck("lz4", "lz4", false),
    { label: "Node.js", ok: nodeOk, detail: process.version, required: true },
    { label: "Docker", ok: docker, detail: docker ? "daemon reachable" : "daemon unavailable (needed to build images)", required: false },
    { label: "e2fsprogs", ok: Boolean(mke2fs), detail: mke2fs ?? "mke2fs not found (needed to build images)", required: false },
    { label: "Pi config", ok: fs.existsSync(config.piConfigDir), detail: config.piConfigDir, required: false },
    { label: "Pig image", ok: Boolean(image), detail: image?.assetDir ?? `${config.image} not built`, required: false },
  ];

  console.log(`Pig home: ${paths.home}`);
  console.log(`Project:  ${config.projectDir}`);
  console.log(`Guest:    ${architecture}, ${config.memory}, ${config.cpus} vCPUs`);
  console.log("");
  for (const check of checks) {
    console.log(`${check.ok ? "ok" : check.required ? "FAIL" : "warn"}  ${check.label.padEnd(12)} ${check.detail}`);
  }
  if (!mke2fs) {
    const install = process.platform === "darwin"
      ? "brew install e2fsprogs"
      : "sudo apt install e2fsprogs";
    console.log(`\nInstall the image builder prerequisite with: ${install}`);
  }
  if (!image) console.log("Build the JVM image with: pig image build");
  return checks.some((check) => check.required && !check.ok) ? 1 : 0;
}

export function printStatus(config: PigConfig, paths: PigPaths): void {
  const image = resolvePigImage(config.image);
  console.log(JSON.stringify({
    home: paths.home,
    project: config.projectDir,
    projectConfig: config.projectConfigPath ?? null,
    userConfig: config.userConfigPath ?? null,
    envScript: config.envScript ?? null,
    image: image ? {
      reference: config.image,
      buildId: image.buildId ?? null,
      architecture: image.arch ?? null,
      assets: image.assetDir,
    } : { reference: config.image, built: false },
    resources: { memory: config.memory, cpus: config.cpus },
    state: {
      pi: config.piConfigDir,
      piExcludedPaths: config.piExcludedPaths,
      piPlatform: paths.piProjectDir,
      gradle: paths.gradleDir,
      sessions: paths.sessionsDir,
      ssl: paths.sslDir,
    },
    network: config.network,
    tcp: config.tcp,
  }, null, 2));
}
