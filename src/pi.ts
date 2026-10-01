import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import type { VM } from "@earendil-works/gondolin";
import { readImageBuildOptions, type ImageBuildOptions } from "./image.js";
import { hostArchitecture } from "./paths.js";
import type { PigPaths } from "./types.js";

interface PromptOptions {
  interactive?: boolean;
  confirm?: (question: string) => Promise<boolean>;
}

async function confirmRebuild(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr });
  const controller = new AbortController();
  terminal.once("close", () => controller.abort());
  terminal.once("SIGINT", () => process.kill(process.pid, "SIGINT"));
  try {
    return /^(y|yes)$/i.test((await terminal.question(question, { signal: controller.signal })).trim());
  } catch (error) {
    if (controller.signal.aborted) return false;
    throw error;
  } finally {
    terminal.close();
  }
}

export async function imagePiVersion(vm: Pick<VM, "exec">): Promise<string> {
  const result = await vm.exec(["/usr/local/bin/pi", "--version"]);
  if (!result.ok) throw new Error(`Could not read VM Pi version: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** Offer an image rebuild without changing the currently running guest. */
export async function requestPiRebuild(
  paths: PigPaths,
  reference: string,
  buildId: string | undefined,
  hostVersion: string | undefined,
  guestVersion: string,
  options: PromptOptions = {},
): Promise<ImageBuildOptions | undefined> {
  if (hostVersion === undefined) return undefined;
  const identity = createHash("sha256").update(`${hostArchitecture()}:${reference}`).digest("hex").slice(0, 16);
  const decisionFile = path.join(paths.home, "metadata", `pi-rebuild-${identity}.json`);
  let declined: { hostVersion?: string; guestVersion?: string } | undefined;
  try {
    declined = JSON.parse(fs.readFileSync(decisionFile, "utf8"));
  } catch {
    // A missing or invalid saved decision should not prevent a normal launch.
  }
  if (declined && declined.hostVersion !== hostVersion) {
    fs.rmSync(decisionFile, { force: true });
    declined = undefined;
  }
  if (hostVersion === guestVersion) return undefined;

  process.stderr.write(`[pig] Host Pi is ${hostVersion}; VM Pi is ${guestVersion}.\n`);
  const sources = readImageBuildOptions(paths, reference, buildId);
  const tag = `'${reference.replaceAll("'", `'"'"'`)}'`;
  const command = `pig image update --tag ${tag}`;
  if (!sources) {
    process.stderr.write(`[pig] Image build sources are unavailable. Rebuild with your Dockerfile using --pi-version host --tag ${tag}.\n`);
    return undefined;
  }
  const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY);
  if (!interactive || (declined?.hostVersion === hostVersion && declined.guestVersion === guestVersion)) {
    process.stderr.write(`[pig] Keeping the current image. To rebuild: ${command}\n`);
    return undefined;
  }
  const accepted = await (options.confirm ?? confirmRebuild)("[pig] Rebuild the image to match? Requires Docker. [y/N] ");
  if (accepted) return { ...sources, piVersion: hostVersion };

  fs.mkdirSync(path.dirname(decisionFile), { recursive: true });
  fs.writeFileSync(decisionFile, `${JSON.stringify({ hostVersion, guestVersion })}\n`);
  process.stderr.write(`[pig] Keeping the current image. To rebuild later: ${command}\n`);
  return undefined;
}
