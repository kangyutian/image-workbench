import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AssetLibrary, validateAssetMetadata } from "./assetLibrary.mjs";

test("personal assets are private until shared and can only be changed by owner or admin", () => {
  const dir = mkdtempSync(join(tmpdir(), "asset-library-"));
  const file = join(dir, "assets.json");
  try {
    const alice = { accountId: "alice", username: "alice", role: "user" };
    const bob = { accountId: "bob", username: "bob", role: "user" };
    const admin = { accountId: "admin", username: "admin", role: "admin" };
    const library = new AssetLibrary({ file });
    const asset = library.create({ name: "front", mimeType: "image/png", size: 30 }, alice);
    assert.equal(library.get(asset.id, bob), null);
    assert.throws(() => library.update(asset.id, bob, { shared: true }), /无权/);
    library.update(asset.id, alice, { shared: true });
    assert.equal(new AssetLibrary({ file }).get(asset.id, bob).name, "front");
    assert.throws(() => library.remove(asset.id, bob), /无权/);
    library.remove(asset.id, admin);
    assert.equal(new AssetLibrary({ file }).list(alice).length, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("validates type and size and does not silently discard corrupt library data", () => {
  assert.throws(() => validateAssetMetadata({ name: "x", mimeType: "text/html", size: 1 }), /格式/);
  assert.equal(validateAssetMetadata({ name: "x", mimeType: "video/mp4", size: 200 * 1024 * 1024 }).size, 200 * 1024 * 1024);
  assert.throws(() => validateAssetMetadata({ name: "x", mimeType: "video/mp4", size: 200 * 1024 * 1024 + 1 }), /大小/);
  const dir = mkdtempSync(join(tmpdir(), "asset-library-invalid-"));
  try {
    const file = join(dir, "assets.json");
    writeFileSync(file, "invalid");
    assert.throws(() => new AssetLibrary({ file }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
