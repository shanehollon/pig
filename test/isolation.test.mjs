import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const cli = path.resolve(import.meta.dirname, "..", "bin", "pig.js");

// No image exists in these temporary homes, so a permitted launch stops at the image check.
const PERMITTED = /is not built for this machine/;
const REFUSED = /Refusing to start/;

function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pig-isolation-test-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const project = path.join(home, "project");
  const pigHome = path.join(home, ".pig");
  fs.mkdirSync(project, { recursive: true });
  return {
    root, home, project, pigHome,
    configure(config) {
      fs.mkdirSync(pigHome, { recursive: true });
      fs.writeFileSync(path.join(pigHome, "config.json"), JSON.stringify(config));
    },
    launch(cwd) {
      const env = { ...process.env, HOME: home, PIG_HOME: pigHome };
      delete env.GONDOLIN_IMAGE_STORE;
      const result = spawnSync(process.execPath, [cli, "exec", "--", "true"], { cwd, encoding: "utf8", env });
      assert.equal(result.status, 1);
      return result.stderr;
    },
  };
}

test("an ordinary project is allowed to start", (t) => {
  const state = setup(t);
  assert.match(state.launch(state.project), PERMITTED);
});

test("a workspace containing Pig's home is refused, even before that home exists", (t) => {
  const state = setup(t);
  assert.match(state.launch(state.home), REFUSED);
  state.configure({});
  assert.match(state.launch(state.home), REFUSED);
});

test("a workspace containing a link to Pig's home is refused", (t) => {
  const state = setup(t);
  const target = path.join(state.root, "elsewhere");
  fs.mkdirSync(target);
  fs.symlinkSync(target, state.pigHome);
  assert.match(state.launch(state.home), REFUSED);
});

test("a workspace containing the linked user configuration is refused", (t) => {
  const state = setup(t);
  fs.mkdirSync(state.pigHome);
  fs.writeFileSync(path.join(state.project, "pig.json"), "{}");
  fs.symlinkSync(path.join(state.project, "pig.json"), path.join(state.pigHome, "config.json"));
  assert.match(state.launch(state.project), REFUSED);
});

test("a workspace containing the host environment script is refused", (t) => {
  const state = setup(t);
  state.configure({ envScript: path.join(state.project, "env.sh") });
  assert.match(state.launch(state.project), REFUSED);
});

test("only writable mounts of Pig's home are refused", (t) => {
  const state = setup(t);
  state.configure({ mounts: [{ host: "~", guest: "/host" }] });
  assert.match(state.launch(state.project), REFUSED);
  state.configure({ mounts: [{ host: "~", guest: "/host", readonly: true }] });
  assert.match(state.launch(state.project), PERMITTED);
});

test("a mount inside the workspace cannot be redirected outside it", (t) => {
  const state = setup(t);
  const data = path.join(state.project, "data");
  const outside = path.join(state.root, "outside");
  fs.mkdirSync(data);
  fs.mkdirSync(outside);
  state.configure({ mounts: [{ host: data, guest: "/data", readonly: true }] });
  assert.match(state.launch(state.project), PERMITTED);
  fs.rmdirSync(data);
  fs.symlinkSync(outside, data);
  assert.match(state.launch(state.project), REFUSED);
});

test("a Pi configuration directory inside the workspace cannot be redirected outside it", (t) => {
  const state = setup(t);
  const agent = path.join(state.project, "agent");
  const outside = path.join(state.root, "outside");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, agent);
  state.configure({ piConfigDir: agent });
  assert.match(state.launch(state.project), REFUSED);
});
