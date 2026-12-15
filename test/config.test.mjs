import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DEFAULT_ALLOWED_HOSTS, findProjectConfig, loadConfig } from "../dist/config.js";
import { projectId, resolvePaths } from "../dist/paths.js";

function temporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pig-test-"));
}

function sha256(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

test("all state paths are rooted beneath PIG_HOME", () => {
  const root = temporaryDirectory();
  const previous = process.env.PIG_HOME;
  process.env.PIG_HOME = path.join(root, "state");
  try {
    const paths = resolvePaths(path.join(root, "project"));
    for (const value of Object.values(paths)) {
      assert.equal(value === paths.home || value.startsWith(`${paths.home}${path.sep}`), true, value);
    }
  } finally {
    if (previous === undefined) delete process.env.PIG_HOME;
    else process.env.PIG_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("fresh PIG_HOME does not need to exist while paths are resolved", () => {
  const root = temporaryDirectory();
  const home = path.join(root, "missing", ".pig");
  const previous = process.env.PIG_HOME;
  process.env.PIG_HOME = home;
  try {
    const paths = resolvePaths(root);
    assert.equal(paths.tmpDir, path.join(home, "tmp"));
    assert.equal(fs.existsSync(home), false);
  } finally {
    if (previous === undefined) delete process.env.PIG_HOME;
    else process.env.PIG_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("project id is stable and distinguishes paths", () => {
  assert.equal(projectId("/work/sample-app"), projectId("/work/sample-app"));
  assert.notEqual(projectId("/work/sample-app"), projectId("/other/sample-app"));
  assert.match(projectId("/work/sample-app"), /^sample-app-[a-f0-9]{12}$/);
});

test("findProjectConfig searches parent directories", () => {
  const root = temporaryDirectory();
  const nested = path.join(root, "one", "two");
  fs.mkdirSync(nested, { recursive: true });
  const configPath = path.join(root, ".pig.json");
  fs.writeFileSync(configPath, "{}\n");
  try {
    assert.equal(findProjectConfig(nested), configPath);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("user and trusted project configuration merge with network defaults", () => {
  const root = temporaryDirectory();
  const state = path.join(root, "state");
  const project = path.join(root, "project");
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  const projectConfig = JSON.stringify({
    cpus: 3,
    network: { allowedHosts: ["project.example"] },
    piExcludedPaths: ["extensions/host-only"],
  });
  fs.writeFileSync(path.join(project, ".pig.json"), projectConfig);
  fs.writeFileSync(path.join(state, "config.json"), JSON.stringify({
    trustedProjects: { [project]: sha256(projectConfig) },
    memory: "2G",
    network: {
      allowedHosts: ["user.example"],
      allowedInternalHosts: ["internal.example"],
    },
    tcp: {
      hosts: {
        "redis.pig.internal:6379": "127.0.0.1:6379",
        "postgres.pig.internal:5432": "127.0.0.1:5432",
      },
    },
  }));
  const previous = process.env.PIG_HOME;
  process.env.PIG_HOME = state;
  try {
    const config = loadConfig(project);
    assert.equal(config.memory, "2G");
    assert.equal(config.cpus, 3);
    assert.equal(config.network.allowedHosts.includes(DEFAULT_ALLOWED_HOSTS[0]), true);
    assert.equal(config.network.allowedHosts.includes("user.example"), true);
    assert.equal(config.network.allowedHosts.includes("project.example"), true);
    assert.deepEqual(config.network.allowedInternalHosts, ["internal.example"]);
    assert.deepEqual(config.tcp.hosts, {
      "redis.pig.internal:6379": "127.0.0.1:6379",
      "postgres.pig.internal:5432": "127.0.0.1:5432",
    });
    assert.deepEqual(config.piExcludedPaths, ["extensions/gondolin", "extensions/host-only"]);
  } finally {
    if (previous === undefined) delete process.env.PIG_HOME;
    else process.env.PIG_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("trust covers only the approved contents of a project configuration", () => {
  const root = fs.realpathSync(temporaryDirectory());
  const state = path.join(root, "state");
  const project = path.join(root, "project");
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  const write = (config) => {
    const contents = JSON.stringify(config);
    fs.writeFileSync(path.join(project, ".pig.json"), contents);
    return sha256(contents);
  };
  const trust = (trustedProjects) =>
    fs.writeFileSync(path.join(state, "config.json"), JSON.stringify({ trustedProjects }));
  const previous = process.env.PIG_HOME;
  process.env.PIG_HOME = state;
  try {
    trust({ [project]: write({ network: { allowedHosts: ["project.example"] } }) });
    assert.equal(loadConfig(project).network.allowedHosts.includes("project.example"), true);

    const changed = write({ mounts: [{ host: "~", guest: "/host" }] });
    assert.throws(() => loadConfig(project), (error) =>
      /changed since you trusted it/.test(error.message)
      && error.message.includes(JSON.stringify({ trustedProjects: { [project]: changed } })));

    // A bare directory list does not say which contents were approved.
    trust([project]);
    assert.throws(() => loadConfig(project), /requires trust/);

    trust({ [project]: changed });
    assert.equal(loadConfig(project).mounts.length, 1);
  } finally {
    if (previous === undefined) delete process.env.PIG_HOME;
    else process.env.PIG_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("environment script paths resolve relative to the declaring config", () => {
  const root = temporaryDirectory();
  const state = path.join(root, "state");
  const project = path.join(root, "project");
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(state, "config.json"), JSON.stringify({ envScript: "env.sh" }));
  const previous = process.env.PIG_HOME;
  process.env.PIG_HOME = state;
  try {
    assert.equal(loadConfig(project).envScript, path.join(state, "env.sh"));
  } finally {
    if (previous === undefined) delete process.env.PIG_HOME;
    else process.env.PIG_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("project configuration cannot execute a host environment script", () => {
  const root = temporaryDirectory();
  const state = path.join(root, "state");
  const project = path.join(root, "project");
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, ".pig.json"), JSON.stringify({ envScript: "env.sh" }));
  const previous = process.env.PIG_HOME;
  process.env.PIG_HOME = state;
  try {
    assert.throws(() => loadConfig(project), /envScript may only be set in the user configuration/);
  } finally {
    if (previous === undefined) delete process.env.PIG_HOME;
    else process.env.PIG_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("project configuration cannot allow access to internal hosts", () => {
  const root = temporaryDirectory();
  const state = path.join(root, "state");
  const project = path.join(root, "project");
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, ".pig.json"), JSON.stringify({
    network: { allowedInternalHosts: ["internal.example"] },
  }));
  const previous = process.env.PIG_HOME;
  process.env.PIG_HOME = state;
  try {
    assert.throws(
      () => loadConfig(project),
      /network\.allowedInternalHosts may only be set in the user configuration/,
    );
  } finally {
    if (previous === undefined) delete process.env.PIG_HOME;
    else process.env.PIG_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("project configuration cannot map raw TCP access to host services", () => {
  const root = temporaryDirectory();
  const state = path.join(root, "state");
  const project = path.join(root, "project");
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, ".pig.json"), JSON.stringify({
    tcp: { hosts: { "redis.pig.internal:6379": "127.0.0.1:6379" } },
  }));
  const previous = process.env.PIG_HOME;
  process.env.PIG_HOME = state;
  try {
    assert.throws(() => loadConfig(project), /tcp may only be set in the user configuration/);
  } finally {
    if (previous === undefined) delete process.env.PIG_HOME;
    else process.env.PIG_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Pi exclusions cannot escape the shared agent directory", () => {
  const root = temporaryDirectory();
  const state = path.join(root, "state");
  const project = path.join(root, "project");
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, ".pig.json"), JSON.stringify({ piExcludedPaths: ["../outside"] }));
  const previous = process.env.PIG_HOME;
  process.env.PIG_HOME = state;
  try {
    assert.throws(() => loadConfig(project), /must be relative to the agent directory/);
  } finally {
    if (previous === undefined) delete process.env.PIG_HOME;
    else process.env.PIG_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
