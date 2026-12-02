import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createVolcanoVideoResultStore, pruneVolcanoVideoResults } from "./volcanoVideoResults.mjs";

function temporaryRoot() {
  return mkdtempSync(join(tmpdir(), "volcano-results-"));
}

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

test("stores provider video bytes under an opaque local URL", async () => {
  const root = temporaryRoot();
  try {
    const store = createVolcanoVideoResultStore({
      root,
      lookupImpl: publicLookup,
      fetchImpl: async (url, options) => {
        assert.equal(options.redirect, "manual");
        if (new URL(url).pathname === "/video.mp4") return new Response(null, { status: 302, headers: { location: "/final.mp4" } });
        assert.equal(String(url), "https://media.example.test/final.mp4");
        return new Response(new Uint8Array([0, 1, 2, 3]), { headers: { "content-type": "video/mp4" } });
      },
    });

    const resultUrl = await store("task_123", "https://media.example.test/video.mp4");

    assert.equal(resultUrl, "/workbench/volcano-video/tasks/task_123/media");
    assert.deepEqual([...readFileSync(join(root, "task_123.mp4"))], [0, 1, 2, 3]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects unsafe result URLs before making an outbound request", async () => {
  const root = temporaryRoot();
  try {
    let requests = 0;
    const store = createVolcanoVideoResultStore({ root, lookupImpl: publicLookup, fetchImpl: async () => { requests += 1; } });
    await assert.rejects(store("task_123", "http://127.0.0.1/secret"), /HTTPS/);
    await assert.rejects(store("task_123", "https://127.0.0.1/secret"), /public host/);
    await assert.rejects(store("../escape", "https://media.example.test/video.mp4"), /task ID/);
    assert.equal(requests, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("enforces a download size cap and removes the partial file", async () => {
  const root = temporaryRoot();
  try {
    const store = createVolcanoVideoResultStore({
      root,
      maxBytes: 3,
      lookupImpl: publicLookup,
      fetchImpl: async () => new Response(new Uint8Array([0, 1, 2, 3]), { headers: { "content-type": "video/mp4" } }),
    });

    await assert.rejects(store("task_123", "https://media.example.test/video.mp4"), /size limit/);
    assert.deepEqual((await import("node:fs")).readdirSync(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reserves space against the aggregate storage cap before downloading", async () => {
  const root = temporaryRoot();
  try {
    let requests = 0;
    const store = createVolcanoVideoResultStore({
      root,
      maxBytes: 4,
      maxStorageBytes: 3,
      lookupImpl: publicLookup,
      fetchImpl: async () => { requests += 1; return new Response("video", { headers: { "content-type": "video/mp4" } }); },
    });

    await assert.rejects(store("task_123", "https://media.example.test/video.mp4"), /storage is full/i);
    assert.equal(requests, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prunes only expired result videos", async () => {
  const root = temporaryRoot();
  try {
    const store = createVolcanoVideoResultStore({ root, lookupImpl: publicLookup, fetchImpl: async () => new Response("video", { headers: { "content-type": "video/mp4" } }) });
    await store("old_task", "https://media.example.test/old.mp4");
    const now = Date.now() + 31 * 24 * 60 * 60 * 1000;
    assert.equal(pruneVolcanoVideoResults({ root, maxAgeMs: 30 * 24 * 60 * 60 * 1000, now }), 1);
    assert.deepEqual((await import("node:fs")).readdirSync(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
