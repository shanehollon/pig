import { spawnSync } from "node:child_process";

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;

export function validatePiVersion(value: string): string {
  if (!VERSION.test(value)) throw new Error(`Invalid Pi version: ${JSON.stringify(value)}`);
  return value;
}

export function hostPiVersion(environment: NodeJS.ProcessEnv = process.env): string | undefined {
  const result = spawnSync("pi", ["--version"], {
    env: environment,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10_000,
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return undefined;
  if (result.error || result.status !== 0) {
    throw new Error(`Could not read host Pi version: ${result.error?.message ?? result.stderr.trim()}`);
  }
  return validatePiVersion(result.stdout.trim());
}
