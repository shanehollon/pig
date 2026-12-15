import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";

const repositoryRoot = path.resolve(import.meta.dirname, "..");
const cli = path.join(repositoryRoot, "bin", "pig.js");

function runPig(args, prepare) {
  const pigHome = mkdtempSync(path.join(os.tmpdir(), "pig-cli-test-"));
  try {
    const env = { ...process.env, PIG_HOME: pigHome };
    prepare?.(pigHome, env);
    return spawnSync(process.execPath, [cli, ...args], {
      cwd: repositoryRoot,
      encoding: "utf8",
      env,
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

function fakeDocker(home, env) {
  writeFileSync(path.join(home, "docker"), '#!/bin/sh\nprintf "%s\\n" "$@"\nexit 42\n', { mode: 0o755 });
  env.PATH = `${home}${path.delimiter}${env.PATH}`;
}

test("selected Pi versions reach Docker and produce distinct image tags", () => {
  const tags = [];
  for (const version of ["0.99.2", "0.99.3"]) {
    const result = runPig(["image", "build", "--pi-version", version], fakeDocker);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /docker failed with exit code 42/);
    const args = result.stdout.trim().split("\n");
    assert.equal(args[args.indexOf("--build-arg") + 1], `PI_VERSION=${version}`);
    tags.push(args[args.indexOf("--tag") + 1]);
  }
  assert.notEqual(tags[0], tags[1]);
});

test("image builds default to the local Pi version", () => {
  const result = runPig(["image", "build"], (home, env) => {
    fakeDocker(home, env);
    writeFileSync(path.join(home, "pi"), '#!/bin/sh\nprintf "0.99.2\\n"\n', { mode: 0o755 });
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /PI_VERSION=0\.99\.2/);
});

test("invalid Pi versions and updates without known sources fail before building", () => {
  const invalid = runPig(["image", "build", "--pi-version", "latest"]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Invalid Pi version/);
  const update = runPig(["image", "update"]);
  assert.equal(update.status, 1);
  assert.match(update.stderr, /Image build sources are unavailable/);
});

test("PIG_HOME expands a leading tilde and ignores an empty value", () => {
  for (const [value, expected] of [["~/custom-pig", "custom-pig"], ["", ".pig"]]) {
    let home;
    const result = runPig(["status"], (directory, env) => {
      home = directory;
      env.HOME = directory;
      env.PIG_HOME = value;
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).home, path.join(home, expected));
  }
});
