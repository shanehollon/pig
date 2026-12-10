import fs from "node:fs";
import { spawnSync } from "node:child_process";
import type { PigConfig } from "./types.js";

const DUMP_ENVIRONMENT = "process.stdout.write(JSON.stringify(process.env))";

function validateScript(filePath: string): void {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new Error(`Environment script does not exist: ${filePath}`);
  }
  if (!stat.isFile()) throw new Error(`Environment script is not a regular file: ${filePath}`);
  if ((stat.mode & 0o022) !== 0) {
    throw new Error(`Environment script must not be group- or world-writable: ${filePath}`);
  }
  const uid = process.getuid?.();
  if (uid !== undefined && stat.uid !== uid) {
    throw new Error(`Environment script must be owned by the current user: ${filePath}`);
  }
}

export function loadHostEnvironment(config: PigConfig): NodeJS.ProcessEnv {
  if (!config.envScript) return process.env;
  validateScript(config.envScript);

  const result = spawnSync(
    "/bin/sh",
    ["-c", '. "$1" && exec "$2" -e "$3" >&3', "pig-env", config.envScript, process.execPath, DUMP_ENVIRONMENT],
    {
      env: process.env,
      encoding: "utf8",
      stdio: ["ignore", "inherit", "inherit", "pipe"],
    },
  );
  if (result.error) throw new Error(`Could not run environment script ${config.envScript}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`Environment script failed with exit code ${result.status ?? 1}: ${config.envScript}`);
  }

  const serialized = result.output[3];
  if (typeof serialized !== "string") throw new Error(`Environment script produced no environment: ${config.envScript}`);
  try {
    return JSON.parse(serialized) as NodeJS.ProcessEnv;
  } catch {
    throw new Error(`Could not read environment produced by: ${config.envScript}`);
  }
}
