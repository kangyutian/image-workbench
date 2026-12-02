import test from "node:test";
import assert from "node:assert/strict";
import { canUseModule, moduleForTask, modulesForUser, validateModuleSelection, WORKBENCH_MODULES } from "./modulePermissions.mjs";

test("legacy accounts retain existing access and their official video flag", () => {
  assert.deepEqual(modulesForUser({ role: "user" }), ["image", "video", "cutout", "print", "suite", "remix"]);
  assert.equal(canUseModule({ role: "user", volcanoVideoEnabled: true }, "official-video"), true);
  assert.equal(canUseModule({ role: "user" }, "assets"), false);
});

test("explicit module selection can restrict users and administrators retain all access", () => {
  const user = { role: "user", volcanoVideoEnabled: true, modules: ["official-video"] };
  assert.equal(canUseModule(user, "image"), false);
  assert.equal(canUseModule(user, "official-video"), true);
  assert.deepEqual(modulesForUser({ role: "admin", modules: [] }), [...WORKBENCH_MODULES]);
  assert.equal(canUseModule(null, "official-video"), false);
});

test("reject invalid module assignments", () => {
  assert.equal(validateModuleSelection(["image", "video"]), true);
  assert.equal(validateModuleSelection(["image", "image"]), false);
  assert.equal(validateModuleSelection(["unknown"]), false);
  assert.equal(validateModuleSelection(null), false);
});

test("task access follows its workflow rather than only its image or video kind", () => {
  const remixUser = { role: "user", modules: ["remix"] };
  assert.equal(canUseModule(remixUser, moduleForTask({ kind: "image", remixProjectId: "p1" })), true);
  assert.equal(canUseModule(remixUser, moduleForTask({ kind: "video" })), false);
  assert.equal(moduleForTask({ kind: "image", input: { preset: "print-extraction" } }), "print");
  assert.equal(moduleForTask({ kind: "image", input: { mode: "product-cutout" } }), "cutout");
  assert.equal(canUseModule({ role: "service" }, "suite"), true);
});
