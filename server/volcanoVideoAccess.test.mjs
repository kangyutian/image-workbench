import assert from "node:assert/strict";
import test from "node:test";
import { canUseVolcanoVideo, isVolcanoVideoTask, isVolcanoVideoTaskInput, withVolcanoVideoAccess } from "./volcanoVideoAccess.mjs";

test("admins always have official video access", () => {
  assert.equal(canUseVolcanoVideo({ role: "admin", volcanoVideoEnabled: false }), true);
  assert.equal(withVolcanoVideoAccess({ role: "admin", volcanoVideoEnabled: true }, false).volcanoVideoEnabled, true);
});

test("ordinary users are denied by default and can be granted or revoked access", () => {
  const user = { username: "studio-user", role: "user" };
  assert.equal(canUseVolcanoVideo(user), false);
  const granted = withVolcanoVideoAccess(user, true);
  assert.equal(canUseVolcanoVideo(granted), true);
  assert.equal(canUseVolcanoVideo(withVolcanoVideoAccess(granted, false)), false);
  assert.equal(user.volcanoVideoEnabled, undefined);
});

test("identifies only official-video workbench tasks and reserved generic inputs", () => {
  assert.equal(isVolcanoVideoTaskInput({ kind: "video", provider: "volcano-official" }), true);
  assert.equal(isVolcanoVideoTaskInput({ kind: "video", provider: "wavespeed" }), false);
  assert.equal(isVolcanoVideoTaskInput({ kind: "image", provider: "volcano-official" }), false);
  assert.equal(isVolcanoVideoTask({ kind: "video", input: { provider: "volcano-official" } }), true);
  assert.equal(isVolcanoVideoTask({ kind: "video", input: { provider: "wavespeed" } }), false);
});
