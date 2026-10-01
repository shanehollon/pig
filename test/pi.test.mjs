import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readImageBuildOptions } from "../dist/image.js";
import { hostArchitecture } from "../dist/paths.js";
import { hostPiVersion, validatePiVersion } from "../dist/pi-version.js";
import { imagePiVersion, requestPiRebuild } from "../dist/pi.js";

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pig-pi-test-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dockerfile = path.join(home, "Dockerfile.custom");
  fs.writeFileSync(dockerfile, "FROM node:24\nARG PI_VERSION\n");
  fs.mkdirSync(path.join(home, "metadata"));
  const metadata = { reference: "pig-custom:test", buildId: "image-a", dockerfile, context: home };
  const legacyFile = path.join(home, "metadata", `image-${hostArchitecture()}.json`);
  fs.writeFileSync(legacyFile, JSON.stringify(metadata));
  let prompts = 0;
  const options = { interactive: true, confirm: async () => { prompts++; return false; } };
  const check = (host = "0.99.2", guest = "0.85.1", overrides = {}) => requestPiRebuild(
    { home }, "pig-custom:test", "image-a", host, guest, { ...options, ...overrides });
  return { home, metadata, legacyFile, check, get prompts() { return prompts; } };
}

test("host Pi detection accepts exact versions and handles an absent installation", (t) => {
  const { home } = setup(t);
  assert.equal(hostPiVersion({ PATH: home }), undefined);
  for (const version of ["0.99.2", "1.0.0-rc.1+build.2"]) {
    fs.writeFileSync(path.join(home, "pi"), `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, { mode: 0o755 });
    assert.equal(hostPiVersion({ PATH: home }), version);
  }
  assert.throws(() => validatePiVersion("latest"), /Invalid Pi version/);
  fs.writeFileSync(path.join(home, "pi"), "#!/bin/sh\necho broken >&2\nexit 1\n", { mode: 0o755 });
  assert.throws(() => hostPiVersion({ PATH: home }), /Could not read host Pi version: broken/);
});

test("matching versions or no host Pi do not prompt", async (t) => {
  const state = setup(t);
  await state.check("0.99.2", "0.99.2");
  await requestPiRebuild({ home: state.home }, "pig-custom:test", "image-a", undefined, "0.85.1", {
    interactive: true, confirm: async () => assert.fail("must not prompt"),
  });
  assert.equal(state.prompts, 0);
});

test("declining keeps the image and suppresses repeat prompts for that mismatch", async (t) => {
  const state = setup(t);
  assert.equal(await state.check(), undefined);
  assert.equal(await state.check(), undefined);
  assert.equal(state.prompts, 1);
  assert.equal(await state.check("0.99.3"), undefined);
  assert.equal(state.prompts, 2);
});

test("a host change that matches the VM resets a previous decline", async (t) => {
  const state = setup(t);
  await state.check();
  await state.check("0.85.1");
  await state.check();
  assert.equal(state.prompts, 2);
});

test("noninteractive startup never prompts or saves a decline", async (t) => {
  const state = setup(t);
  assert.equal(await state.check("0.99.2", "0.85.1", { interactive: false }), undefined);
  assert.equal(state.prompts, 0);
  await state.check();
  assert.equal(state.prompts, 1);
});

test("accepting preserves custom sources and selects the exact host version", async (t) => {
  const state = setup(t);
  assert.deepEqual(await state.check("0.99.2", "0.85.1", { confirm: async () => true }), {
    reference: state.metadata.reference,
    dockerfile: state.metadata.dockerfile,
    context: state.metadata.context,
    piVersion: "0.99.2",
  });
});

test("the real prompt accepts yes and treats enter or EOF as no", (t) => {
  for (const [input, expected] of [["Y\n", "0.99.2"], ["\n", "keep"], ["", "keep"]]) {
    const state = setup(t);
    const script = `
      import { requestPiRebuild } from ${JSON.stringify(path.resolve(import.meta.dirname, "../dist/pi.js"))};
      const result = await requestPiRebuild({ home: ${JSON.stringify(state.home)} }, "pig-custom:test", "image-a", "0.99.2", "0.85.1", { interactive: true });
      console.log(result?.piVersion ?? "keep");
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { input, encoding: "utf8", timeout: 5_000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), expected);
  }
});

test("missing sources and metadata from another build cannot trigger a default-image rebuild", async (t) => {
  const state = setup(t);
  fs.writeFileSync(state.legacyFile, JSON.stringify({ ...state.metadata, buildId: "another-image" }));
  assert.equal(await state.check(), undefined);
  assert.equal(state.prompts, 0);
  fs.writeFileSync(state.legacyFile, JSON.stringify({ ...state.metadata, dockerfile: "missing.Dockerfile" }));
  assert.equal(await state.check(), undefined);
  assert.equal(state.prompts, 0);
});

test("per-build sources survive later builds of other images", (t) => {
  const state = setup(t);
  const identity = createHash("sha256").update("image-a").digest("hex").slice(0, 16);
  fs.writeFileSync(path.join(state.home, "metadata", `image-${hostArchitecture()}-${identity}.json`), JSON.stringify(state.metadata));
  fs.writeFileSync(state.legacyFile, JSON.stringify({ ...state.metadata, buildId: "image-b" }));
  assert.deepEqual(readImageBuildOptions({ home: state.home }, "pig-alias:test", "image-a"), {
    reference: "pig-alias:test", dockerfile: state.metadata.dockerfile, context: state.home,
  });
});

test("malformed saved decisions do not prevent a rebuild prompt", async (t) => {
  const state = setup(t);
  await state.check();
  const saved = fs.readdirSync(path.join(state.home, "metadata")).find((file) => file.startsWith("pi-rebuild-"));
  fs.writeFileSync(path.join(state.home, "metadata", saved), "{broken");
  await state.check();
  assert.equal(state.prompts, 2);
});

test("version checks use the executable in the image and surface failures", async () => {
  const vm = { exec: async (command) => {
    assert.deepEqual(command, ["/usr/local/bin/pi", "--version"]);
    return { ok: true, stdout: "0.85.1\n", stderr: "" };
  } };
  assert.equal(await imagePiVersion(vm), "0.85.1");
  await assert.rejects(imagePiVersion({ exec: async () => ({ ok: false, stderr: "broken" }) }), /Could not read VM Pi version: broken/);
});
