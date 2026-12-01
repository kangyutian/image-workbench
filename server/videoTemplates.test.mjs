import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { VideoTemplateStore } from "./videoTemplates.mjs";

test("sample templates preserve video settings and enforce owner and sharing", () => {
  const dir = mkdtempSync(join(tmpdir(), "video-templates-"));
  try {
    const file = join(dir, "templates.json");
    const store = new VideoTemplateStore({ file });
    const alice = { accountId: "alice", username: "alice", role: "user" };
    const bob = { accountId: "bob", username: "bob", role: "user" };
    const task = { id: "task-1", accountId: "alice", status: "done", input: { provider: "volcano-official", model: "doubao-seedance-2.0", prompt: "move slowly", ratio: "9:16", duration: 5, resolution: "720p", generateAudio: false, private: "secret" } };
    assert.throws(() => store.create({ name: "x", task }, bob));
    const result = store.create({ name: "x", task, assetIds: ["a".repeat(32)] }, alice);
    assert.equal(result.settings.prompt, "move slowly");
    assert.equal("private" in result.settings, false);
    assert.equal(store.get(result.id, bob), null);
    store.update(result.id, { shared: true }, alice);
    assert.equal(new VideoTemplateStore({ file }).get(result.id, bob).name, "x");
    assert.throws(() => store.remove(result.id, bob));
    store.remove(result.id, alice);
    assert.equal(store.list(alice).length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
