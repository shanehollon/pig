import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const cli = path.join(repositoryRoot, "bin", "pig.js");

function runPig(args) {
  const pigHome = mkdtempSync(path.join(os.tmpdir(), "pig-cli-test-"));
  try {
    return spawnSync(process.execPath, [cli, ...args], {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: { ...process.env, PIG_HOME: pigHome },
    });
  } finally {
    rmSync(pigHome, { recursive: true, force: true });
  }
}

test("custom image build options reach Dockerfile validation", () => {
  const result = runPig([
    "image",
    "build",
    "--dockerfile",
    "missing.Dockerfile",
    "--context",
    ".",
    "--tag",
    "pig-custom:test",
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Dockerfile does not exist: .*missing\.Dockerfile/);
});

test("unknown image build options are rejected", () => {
  const result = runPig(["image", "build", "--unknown", "value"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage: pig image build/);
});
