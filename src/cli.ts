import fs from "node:fs";
import { loadConfig } from "./config.js";
import { doctor, printStatus } from "./doctor.js";
import { buildJvmImage, readImageBuildOptions, resolvePigImage, type ImageBuildOptions } from "./image.js";
import { resolvePaths } from "./paths.js";
import type { PigConfig } from "./types.js";
import { runCommand, runPi, runShell, type RuntimeOverrides } from "./vm.js";

const VERSION: string = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

function help(): void {
  console.log(`pig ${VERSION} — run Pi in a Gondolin/QEMU VM

Usage:
  pig [pi arguments...]             Run Pi in the current project
  pig run [options] -- [pi args]   Run Pi with resource overrides
  pig shell [options]              Open a shell in the project VM
  pig exec [options] -- COMMAND    Run a command in the project VM
  pig image build [options]        Build a JVM guest image
  pig image update [options]       Rebuild the configured image to match host Pi
  pig doctor                       Check host prerequisites and image status
  pig status                       Show resolved configuration and state paths

Run/shell options:
  --memory SIZE     Guest RAM, e.g. 2G or 4096M
  --cpus COUNT      Guest vCPU count
  --image REF       Gondolin image reference
  --debug           Show Gondolin debug logging

Image build options:
  --dockerfile FILE Dockerfile to build (default: bundled JVM image)
  --context DIR     Docker build context (default: Dockerfile directory)
  --tag REF         Gondolin image reference (default: configured image)
  --pi-version VER  Pi npm version, or host (default: host version when installed)

Configuration:
  ~/.pig/config.json               User defaults
  .pig.json                        Project overrides (searched upward)
  PIG_HOME                         State directory (default: ~/.pig)
`);
}

function parseImageBuildArgs(args: string[], defaultReference: string): ImageBuildOptions {
  const options: ImageBuildOptions = { reference: defaultReference };
  for (let index = 0; index < args.length; index += 2) {
    const arg = args[index];
    const value = args[index + 1];
    if (!value || !["--dockerfile", "--context", "--tag", "--pi-version"].includes(arg ?? "")) {
      throw new Error("Usage: pig image build [--dockerfile FILE] [--context DIR] [--tag REF] [--pi-version VERSION|host]");
    }
    if (arg === "--dockerfile") options.dockerfile = value;
    else if (arg === "--context") options.context = value;
    else if (arg === "--pi-version") options.piVersion = value;
    else options.reference = value;
  }
  return options;
}

function parseRuntimeArgs(args: string[]): { overrides: RuntimeOverrides; rest: string[] } {
  const overrides: RuntimeOverrides = {};
  let index = 0;
  while (index < args.length) {
    const arg = args[index];
    if (arg === "--") return { overrides, rest: args.slice(index + 1) };
    if (arg === "--debug") {
      overrides.debug = true;
      index += 1;
      continue;
    }
    if (arg === "--memory" || arg === "--cpus" || arg === "--image") {
      const value = args[index + 1];
      if (!value) throw new Error(`${arg} requires a value`);
      if (arg === "--memory") overrides.memory = value;
      else if (arg === "--image") overrides.image = value;
      else {
        const cpus = Number(value);
        if (!Number.isInteger(cpus) || cpus < 1) throw new Error(`Invalid CPU count: ${value}`);
        overrides.cpus = cpus;
      }
      index += 2;
      continue;
    }
    return { overrides, rest: args.slice(index) };
  }
  return { overrides, rest: [] };
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const command = args[0];
  if (command === "help" || command === "--help" || command === "-h") {
    help();
    return 0;
  }
  if (command === "--version" || command === "-v") {
    console.log(VERSION);
    return 0;
  }

  const config: PigConfig = loadConfig();
  const paths = resolvePaths(config.projectDir);

  if (command === "doctor") return doctor(config, paths);
  if (command === "status") {
    printStatus(config, paths);
    return 0;
  }
  if (command === "image") {
    if (args[1] !== "build" && args[1] !== "update") throw new Error("Usage: pig image build|update [options]");
    let options = parseImageBuildArgs(args.slice(2), config.image);
    if (args[1] === "update") {
      const reference = options.reference ?? config.image;
      const image = resolvePigImage(reference);
      const sources = readImageBuildOptions(paths, reference, image?.source === "ref" ? image.buildId : undefined);
      if (!sources) throw new Error("Image build sources are unavailable. Use pig image build --dockerfile FILE --pi-version host to rebuild explicitly.");
      options = { ...sources, ...options, piVersion: options.piVersion ?? "host" };
    }
    const result = await buildJvmImage(paths, options);
    console.log(`Built ${result.reference} (${result.architecture})`);
    console.log(`Build ID: ${result.buildId}`);
    console.log(`Assets:   ${result.assetDir}`);
    return 0;
  }
  if (command === "shell") {
    const { overrides, rest } = parseRuntimeArgs(args.slice(1));
    if (rest.length > 0) throw new Error(`Unexpected shell arguments: ${rest.join(" ")}`);
    return runShell(config, paths, overrides);
  }
  if (command === "exec") {
    const { overrides, rest } = parseRuntimeArgs(args.slice(1));
    if (rest.length === 0) throw new Error("Usage: pig exec [options] -- COMMAND [ARG ...]");
    return runCommand(config, paths, rest, overrides);
  }
  if (command === "run") {
    const { overrides, rest } = parseRuntimeArgs(args.slice(1));
    return runPi(config, paths, rest, overrides);
  }

  return runPi(config, paths, args, {});
}

try {
  process.exitCode = await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[pig] error: ${message}`);
  process.exitCode = 1;
}
