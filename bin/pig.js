#!/usr/bin/env node

import path from "node:path";
import { pigHome as resolvePigHome } from "../dist/paths.js";

const pigHome = resolvePigHome();

process.env.PIG_HOME = pigHome;
process.env.GONDOLIN_IMAGE_STORE ??= path.join(pigHome, "images");
process.env.GONDOLIN_CHECKPOINT_DIR ??= path.join(pigHome, "checkpoints");
process.env.GONDOLIN_SESSIONS_DIR ??= path.join(pigHome, "runtime", "sessions");

await import("../dist/cli.js");
