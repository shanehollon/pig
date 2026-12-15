import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
const metadata = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pig-package-check-")));

const npmEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^npm_config_dry_run$/i.test(key)),
);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 120_000,
    env: command === "npm" ? npmEnv : process.env,
    ...options,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

try {
  const output = run("npm", ["pack", "--json", "--pack-destination", temporary]);
  // npm may print the prepack build output before the JSON result.
  const packages = JSON.parse(output.slice(output.indexOf("[")));
  assert.equal(packages.length, 1);
  const packed = packages[0];
  const files = new Set(packed.files.map((file) => file.path));
  for (const required of [
    "package.json", "bin/pig.js", "dist/cli.js", "dist/image.js",
    "images/jvm/Dockerfile", "images/jvm/gondolin.json", "README.md", "LICENSE",
  ]) {
    assert.ok(files.has(required), `Missing package file: ${required}`);
  }
  for (const file of files) {
    assert.match(
      file,
      /^(?:package\.json|bin\/pig\.js|dist\/[^/]+\.js|images\/jvm\/(?:Dockerfile|gondolin\.json)|README\.md|LICENSE)$/,
      `Unexpected package file: ${file}`,
    );
  }

  const prefix = path.join(temporary, "installed");
  run("npm", [
    "install", "--global", "--prefix", prefix,
    "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline",
    path.join(temporary, packed.filename),
  ]);
  const installed = path.join(prefix, "lib", "node_modules", ...metadata.name.split("/"));
  assert.ok(!fs.existsSync(path.join(installed, "src")), "Source checkout must not be required");
  assert.ok(!fs.existsSync(path.join(installed, "node_modules", "typescript")), "Compiler must not be required");

  const workspace = path.join(temporary, "workspace");
  fs.mkdirSync(workspace);
  const env = {
    ...process.env,
    PIG_HOME: path.join(temporary, "state"),
    GONDOLIN_IMAGE_STORE: path.join(temporary, "state", "images"),
  };
  const cli = path.join(prefix, "bin", "pig");
  const options = { cwd: workspace, env };
  assert.equal(run(cli, ["--version"], options).trim(), metadata.version);
  assert.match(run(cli, ["--help"], options), /Usage:/);
  const status = JSON.parse(run(cli, ["status"], options));
  assert.equal(status.project, workspace);
  assert.equal(status.home, env.PIG_HOME);

  // Reach Docker with the default bundled image sources, without building a VM.
  const tools = path.join(temporary, "tools");
  fs.mkdirSync(tools);
  fs.writeFileSync(path.join(tools, "docker"), '#!/bin/sh\nprintf "%s\\n" "$@"\nexit 42\n', { mode: 0o755 });
  const image = spawnSync(cli, ["image", "build"], {
    ...options,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...env, PATH: `${tools}${path.delimiter}${env.PATH ?? ""}` },
  });
  assert.equal(image.error, undefined, image.error?.message);
  assert.equal(image.status, 1);
  assert.match(image.stderr, /docker failed with exit code 42/);
  const dockerArgs = image.stdout.trim().split("\n");
  assert.equal(dockerArgs[dockerArgs.indexOf("--file") + 1], path.join(installed, "images", "jvm", "Dockerfile"));
  assert.equal(dockerArgs.at(-1), path.join(installed, "images", "jvm"));

  console.log(`Verified ${metadata.name}@${metadata.version}: ${files.size} package files, installed CLI, and bundled image sources.`);
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
