import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cleanVolcanoAccountKey, createVolcanoAccountKeyStore } from "./volcanoVideoAccountKeys.mjs";

test("account Keys are sealed and cannot be opened under a different account or version", () => {
  const directory = mkdtempSync(join(tmpdir(), "volcano-account-key-test-"));
  try {
    const file = join(directory, "master");
    const key = cleanVolcanoAccountKey("  fixture-password-like-token  ");
    const stored = createVolcanoAccountKeyStore(file).seal("one", key);
    assert.ok(!JSON.stringify(stored).includes(key));
    const reopened = createVolcanoAccountKeyStore(file);
    assert.equal(reopened.open("one", stored), key);
    assert.throws(() => reopened.open("two", stored), /无法读取/);
    assert.throws(() => reopened.open("one", stored, "old-version"), /已更换/);
    assert.throws(() => cleanVolcanoAccountKey("value with spaces"), /有效/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
