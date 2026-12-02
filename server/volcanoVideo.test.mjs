import assert from "node:assert/strict";
import test from "node:test";
import {
  createVolcanoVideoClient,
  normalizeVolcanoVideoInput,
  volcanoVideoPayloadFor,
  volcanoVideoStatus,
  validateVolcanoVideoInput,
} from "./volcanoVideo.mjs";

test("normalizes prompt and default settings for Seedance 2.0", () => {
  assert.deepEqual(normalizeVolcanoVideoInput({
    model: "doubao-seedance-2.0",
    prompt: "  A camera pans across a tea garden.  ",
  }), {
    model: "doubao-seedance-2.0",
    prompt: "A camera pans across a tea garden.",
    ratio: "adaptive",
    resolution: "720p",
    duration: 5,
    generateAudio: true,
  });
});

test("validates model-specific duration limits and prompt requirement", () => {
  assert.deepEqual(validateVolcanoVideoInput({
    model: "doubao-seedance-2.0",
    prompt: "A short product video",
    duration: 16,
    ratio: "16:9",
    resolution: "720p",
  }), ["Seedance 2.0 时长须为 4–15 秒，或选择智能时长。"]);

  assert.deepEqual(validateVolcanoVideoInput({
    model: "doubao-seedance-2.5",
    prompt: "  ",
    duration: 31,
    ratio: "16:9",
    resolution: "720p",
  }), [
    "请输入提示词。",
    "Seedance 2.5 时长须为 4–30 秒，或选择智能时长。",
  ]);
});

test("rejects unsupported models instead of silently falling back to Seedance 2.0", () => {
  assert.deepEqual(validateVolcanoVideoInput({ model: "unlisted-model", prompt: "A video" }), ["请选择有效的 Seedance 模型。"]);
});

test("serializes text-to-video input using the documented REST contract", () => {
  assert.deepEqual(volcanoVideoPayloadFor({
    model: "doubao-seedance-2.5",
    prompt: "一段果茶宣传视频",
    duration: 12,
    ratio: "9:16",
    resolution: "1080p",
    generateAudio: false,
  }, "account-hash"), {
    model: "doubao-seedance-2.5",
    content: [{ type: "text", text: "一段果茶宣传视频" }],
    resolution: "1080p",
    ratio: "9:16",
    duration: 12,
    generate_audio: false,
    watermark: false,
    safety_identifier: "account-hash",
  });
});

test("maps terminal provider states to workbench task states", () => {
  assert.equal(volcanoVideoStatus("queued"), "queued");
  assert.equal(volcanoVideoStatus("running"), "running");
  assert.equal(volcanoVideoStatus("succeeded"), "done");
  assert.equal(volcanoVideoStatus("failed"), "error");
  assert.equal(volcanoVideoStatus("expired"), "error");
  assert.equal(volcanoVideoStatus("cancelled"), "cancelled");
  assert.equal(volcanoVideoStatus("unknown"), "running");
});

test("uses Bearer auth for task creation and URL-encodes task IDs for queries", async () => {
  const calls = [];
  const client = createVolcanoVideoClient({
    apiKey: "test-key",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(calls.length === 1 ? { id: "task/1" } : { id: "task/1", status: "queued" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  await client.createTask({ model: "doubao-seedance-2.0", content: [] });
  await client.getTask("task/1");

  assert.equal(calls[0].url, "https://zhenze-huhehaote.cmecloud.cn/api/v3/contents/generations/tasks");
  assert.equal(calls[0].init.headers.Authorization, "Bearer test-key");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[1].url, "https://zhenze-huhehaote.cmecloud.cn/api/v3/contents/generations/tasks/task%2F1");
  assert.equal(calls[1].init.method, "GET");
});
