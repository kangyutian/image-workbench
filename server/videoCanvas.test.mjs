import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VideoCanvasStore, validateCanvasGraph } from "./videoCanvas.mjs";

test("canvas graphs preserve node positions and reject invalid references", () => {
  const graph = { nodes: [{ id: "a", type: "asset", refId: "abc", x: 10, y: 20 }, { id: "b", type: "task", refId: "task-1", x: 50, y: 80 }], edges: [{ from: "a", to: "b" }] };
  assert.deepEqual(validateCanvasGraph(graph), graph);
  assert.throws(() => validateCanvasGraph({ ...graph, edges: [{ from: "a", to: "missing" }] }), /连线/);
  assert.throws(() => validateCanvasGraph({ ...graph, nodes: [graph.nodes[0], graph.nodes[0]] }), /节点/);
});

test("canvas persistence isolates account owners", () => {
  const dir = mkdtempSync(join(tmpdir(), "canvas-store-"));
  try {
    const file = join(dir, "canvases.json");
    const store = new VideoCanvasStore({ file });
    const alice = { username: "alice", accountId: "a" };
    const bob = { username: "bob", accountId: "b" };
    const canvas = store.create("Campaign", alice);
    const graph = { nodes: [{ id: "n", type: "asset", refId: "asset1", x: 12, y: 23 }], edges: [] };
    store.update(canvas.id, alice, { graph });
    assert.deepEqual(new VideoCanvasStore({ file }).get(canvas.id, alice).graph, graph);
    assert.equal(store.get(canvas.id, bob), null);
    assert.throws(() => store.update(canvas.id, bob, { name: "x" }), /无权/);
    assert.throws(() => store.remove(canvas.id, bob), /无权/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
