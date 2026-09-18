#!/usr/bin/env node

import os from "node:os";
import path from "node:path";

const pigHome = path.resolve(
  process.env.PIG_HOME ?? path.join(os.homedir(), ".pig"),
);

process.env.PIG_HOME = pigHome;
process.env.GONDOLIN_IMAGE_STORE ??= path.join(pigHome, "images");
process.env.GONDOLIN_CHECKPOINT_DIR ??= path.join(pigHome, "checkpoints");
process.env.GONDOLIN_SESSIONS_DIR ??= path.join(pigHome, "runtime", "sessions");

await import("../dist/cli.js");
