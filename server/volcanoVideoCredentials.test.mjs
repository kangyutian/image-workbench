import assert from "node:assert/strict";
import test from "node:test";
import { publicTask } from "./imageUploads.mjs";
import { assignVolcanoVideoKey, describeVolcanoVideoKeys, keyForVolcanoTask, selectVolcanoVideoKey } from "./volcanoVideoCredentials.mjs";

const env = { ARK_API_KEY: "shared-fixture", ARK_VIDEO_API_KEY_1: "first-fixture", ARK_VIDEO_API_KEY_2: "second-fixture" };
const users = [
  { accountId: "a", username: "alice", role: "user", modules: [] },
  { accountId: "b", username: "bob", role: "user", modules: ["official-video"] },
];

test("binds separate keys to account IDs and exposes only slots and status", () => {
  const assigned = assignVolcanoVideoKey(assignVolcanoVideoKey(users, "1", "a"), "2", "b");
  assert.deepEqual(assigned[0].modules, ["official-video"]);
  assert.equal(keyForVolcanoTask(env, selectVolcanoVideoKey(env, "a", assigned)), env.ARK_VIDEO_API_KEY_1);
  assert.equal(keyForVolcanoTask(env, selectVolcanoVideoKey(env, "b", assigned)), env.ARK_VIDEO_API_KEY_2);
  assert.throws(() => assignVolcanoVideoKey(assigned, "3", "a"), /已绑定/);
  assert.throws(() => assignVolcanoVideoKey(assigned, "1", "b"), /已绑定|已分配/);
  assert.throws(() => selectVolcanoVideoKey(env, "recreated-account", assigned), /尚未分配/);
  assert.equal(keyForVolcanoTask(env, selectVolcanoVideoKey(env, "b", assignVolcanoVideoKey(users, "1", "a"))), env.ARK_API_KEY);
  assert.throws(() => selectVolcanoVideoKey(env, "a", assignVolcanoVideoKey(assigned, "1", null)), /尚未分配/);
  const summary = describeVolcanoVideoKeys(env, assigned);
  assert.equal(summary.slots.length, 5);
  assert.deepEqual(summary.slots[0], { id: "1", status: "ready", accountId: "a" });
  assert.doesNotMatch(JSON.stringify(summary), /fixture/);
});

test("keeps the original key for an old task and rejects a changed or duplicate key for production", () => {
  const assigned = assignVolcanoVideoKey(users, "1", "a");
  const credential = selectVolcanoVideoKey(env, "a", assigned);
  const reassigned = assignVolcanoVideoKey(assignVolcanoVideoKey(assigned, "1", null), "2", "a");
  assert.equal(keyForVolcanoTask(env, credential), env.ARK_VIDEO_API_KEY_1);
  assert.equal(keyForVolcanoTask(env, selectVolcanoVideoKey(env, "a", reassigned)), env.ARK_VIDEO_API_KEY_2);
  assert.throws(() => keyForVolcanoTask({ ...env, ARK_VIDEO_API_KEY_1: "rotated" }, credential), /原密钥/);
  assert.throws(() => selectVolcanoVideoKey({ ...env, ARK_VIDEO_API_KEY_2: env.ARK_VIDEO_API_KEY_1 }, "a", assigned), /重复/);
  assert.throws(() => selectVolcanoVideoKey({ ARK_API_KEY: "shared-fixture" }, "a", assigned), /尚未配置/);
  assert.equal(keyForVolcanoTask(env, undefined), env.ARK_API_KEY);
  assert.equal(keyForVolcanoTask(env, selectVolcanoVideoKey({ ARK_API_KEY: env.ARK_API_KEY }, "a", users)), env.ARK_API_KEY);
  assert.equal(publicTask({ input: {}, volcanoCredential: credential }).volcanoCredential, undefined);
});
