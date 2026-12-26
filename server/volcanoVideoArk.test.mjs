import test from "node:test";
import assert from "node:assert/strict";
import {
  createVolcanoVideoClient,
  VOLCANO_VIDEO_API_BASE_URL,
  VOLCANO_VIDEO_MODELS,
} from "./volcanoVideo.mjs";

test("Volcano video uses the Ark API host and versioned Seedance model IDs", () => {
  assert.equal(VOLCANO_VIDEO_API_BASE_URL, "https://ark.cn-beijing.volces.com");
  assert.equal(VOLCANO_VIDEO_MODELS["doubao-seedance-2.0"].apiModelId, "doubao-seedance-2-0-260128");
  assert.equal(VOLCANO_VIDEO_MODELS["doubao-seedance-2.0-fast"].apiModelId, "doubao-seedance-2-0-fast-260128");
  assert.equal(VOLCANO_VIDEO_MODELS["doubao-seedance-2.0-mini"].apiModelId, "doubao-seedance-2-0-mini-260615");
  assert.equal(VOLCANO_VIDEO_MODELS["doubao-seedance-2.5"].apiModelId, "doubao-seedance-2-5-260628");
  assert.equal(VOLCANO_VIDEO_MODELS["doubao-seedance-2.5-flash"].apiModelId, "doubao-seedance-2-5-flash-261115");
  assert.ok(Object.values(VOLCANO_VIDEO_MODELS).every((model) => model.apiModelId));
  assert.equal(VOLCANO_VIDEO_MODELS["doubao-seedance-2.0"].maxImages, 9);
  assert.equal(VOLCANO_VIDEO_MODELS["doubao-seedance-2.0-fast"].maxImages, 9);
  assert.equal(VOLCANO_VIDEO_MODELS["doubao-seedance-2.0-mini"].maxImages, 9);
  assert.equal(VOLCANO_VIDEO_MODELS["doubao-seedance-2.5"].maxImages, 30);
  assert.equal(VOLCANO_VIDEO_MODELS["doubao-seedance-2.5-flash"].maxImages, 10);
});

test("Ark client submits, polls, and cancels tasks with Bearer API-key auth", async () => {
  const calls = [];
  const client = createVolcanoVideoClient({
    apiKey: "ark-test-key",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return Response.json({ id: "task-123", status: "queued" });
    },
  });

  await client.createTask({ model: "doubao-seedance-2-5-260628" });
  await client.getTask("task-123");
  await client.deleteTask("task-123");

  assert.deepEqual(calls.map(({ url, options }) => [url, options.method]), [
    ["https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks", "POST"],
    ["https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks/task-123", "GET"],
    ["https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks/task-123", "DELETE"],
  ]);
  assert.ok(calls.every(({ options }) => options.headers.Authorization === "Bearer ark-test-key"));
  assert.deepEqual(JSON.parse(calls[0].options.body), { model: "doubao-seedance-2-5-260628" });
});

test("task GET rejects malformed HTTP 200 responses without exposing their bodies", async () => {
  const replies = [
    new Response("<html>private gateway page</html>"),
    Response.json(null), Response.json([]), Response.json({}), Response.json({ status: ["running"] }),
    Response.json({ status: " " }), Response.json({ status: "unexpected" }),
    Response.json({ status: "running", task_id: "another" }),
    Response.json({ status: "running", id: ["remote"] }),
    Response.json({ status: "completed", content: { video_url: 42 } }),
    Response.json({ status: "succeeded", content: { video_url: "   " } }),
    Response.json({ status: "succeeded", content: { video_url: "not a URL" } }),
    Response.json({ status: "succeeded", content: { video_url: "http://videos.example/result.mp4" } }),
  ];
  for (const reply of replies) {
    const client = createVolcanoVideoClient({ apiKey: "test-only", fetchImpl: async () => reply });
    await assert.rejects(client.getTask("remote"), error => /查询/.test(error.message) && !error.message.includes("private"));
  }
});

test("malformed recent-task GET responses cannot be taken for an empty list", async () => {
  const replies = [new Response("<html>"), Response.json({}), Response.json({ items: {} }), Response.json({ items: [] })];
  const client = createVolcanoVideoClient({ apiKey: "test-only", fetchImpl: async () => replies.shift() });
  for (let i = 0; i < 3; i++) await assert.rejects(client.recentTasks(), /查询/);
  assert.deepEqual(await client.recentTasks(), { items: [] });
});

test("a non-JSON error retains the provider HTTP status and a broken POST is never repeated", async () => {
  const calls = [];
  const client = createVolcanoVideoClient({
    apiKey: "test-only",
    fetchImpl: async (_, { method }) => {
      calls.push(method);
      return new Response("<html>", { status: method === "GET" ? 403 : 200 });
    },
  });
  await assert.rejects(client.getTask("remote"), { statusCode: 403 });
  assert.deepEqual(await client.createTask({}), {});
  assert.deepEqual(calls, ["GET", "POST"]);
});
