import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { piAgentMounts } from "../dist/pi-agent.js";

test("Pi config links that leave the config directory are reported unless excluded", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pig-agent-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const piConfigDir = path.join(root, "agent");
  const dotfiles = path.join(root, "dotfiles");
  fs.mkdirSync(piConfigDir);
  fs.mkdirSync(path.join(dotfiles, "extensions"), { recursive: true });
  fs.writeFileSync(path.join(dotfiles, "settings.json"), "{}");
  fs.writeFileSync(path.join(piConfigDir, "models.json"), "{}");
  fs.symlinkSync("models.json", path.join(piConfigDir, "inside.json"));
  for (const name of ["settings.json", "extensions"]) {
    fs.symlinkSync(path.join(dotfiles, name), path.join(piConfigDir, name));
  }
  const write = t.mock.method(process.stderr, "write", () => true);
  const warnings = (piExcludedPaths) => {
    write.mock.resetCalls();
    piAgentMounts({ piConfigDir, piExcludedPaths }, { piProjectDir: path.join(root, "state") });
    return write.mock.calls.map((call) => call.arguments[0]).join("");
  };

  const output = warnings([]);
  assert.match(output, /settings\.json/);
  assert.match(output, /extensions/);
  assert.doesNotMatch(output, /inside\.json|models\.json/);
  assert.equal(warnings(["settings.json", "extensions"]), "");
});
