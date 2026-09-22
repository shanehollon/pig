import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadHostEnvironment } from "../dist/environment.js";

function config(envScript) {
  return { envScript };
}

test("environment scripts add and override host variables", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pig-env-test-"));
  const script = path.join(root, "env.sh");
  fs.writeFileSync(script, "export PIG_ENV_TEST='value with = and spaces'\n");
  try {
    const environment = loadHostEnvironment(config(script));
    assert.equal(environment.PIG_ENV_TEST, "value with = and spaces");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("environment scripts must not be writable by other users", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pig-env-test-"));
  const script = path.join(root, "env.sh");
  fs.writeFileSync(script, "export PIG_ENV_TEST=value\n", { mode: 0o666 });
  fs.chmodSync(script, 0o666);
  try {
    assert.throws(() => loadHostEnvironment(config(script)), /must not be group- or world-writable/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
