import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RealFSProvider } from "@earendil-works/gondolin";
import { rootOwnedProvider } from "../dist/provider.js";

test("host-backed providers report root ownership", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pig-provider-test-"));
  const file = path.join(root, "file.txt");
  fs.writeFileSync(file, "test\n");
  const provider = rootOwnedProvider(new RealFSProvider(root));

  try {
    assert.equal(provider.statSync("/file.txt").uid, 0);
    assert.equal(provider.statSync("/file.txt").gid, 0);
    assert.equal((await provider.lstat("/file.txt")).uid, 0);

    const handle = await provider.open("/file.txt", "r");
    try {
      assert.equal((await handle.stat()).uid, 0);
      assert.equal(handle.statSync().gid, 0);
    } finally {
      await handle.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
