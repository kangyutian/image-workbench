import assert from "node:assert/strict";
import test from "node:test";
import { createSignedAssetUrl, createSignedVideoImageUrl, verifySignedVideoImage } from "./assetAccess.mjs";
import { CME_VIDEO_MODELS, createVolcanoVideoClient, volcanoVideoPayloadFor } from "./volcanoVideo.mjs";
import { runVolcanoVideoTask } from "./volcanoVideoWorker.mjs";

const options = { baseUrl: "https://studio.example", secret: "test-only", now: Date.now() };
const image = (n) => ({ stagedUploadId: "upload-" + n, stagedPath: "private/" + n + ".png", mimeType: "image/png", size: 5504023 });
const task = {
  id: "local-1", status: "queued", accountId: "member-a", submissionTag: "a".repeat(64), volcanoCredential: { provider: "cme" },
  input: { provider: "volcano-official", model: "doubao-seedance-2.0", prompt: "场景", duration: 15, ratio: "9:16", referenceImages: [image(1), image(2)] },
};

test("signed image access is short-lived and scoped to the exact submission, owner and image", () => {
  const url = new URL(createSignedVideoImageUrl(task, 1, options));
  assert.equal(url.pathname, "/workbench/_provider/video-images/local-1/1");
  assert.doesNotMatch(url.href, /member-a|private|upload-1|a{64}/);
  const token = url.searchParams.get("token");
  assert.deepEqual(verifySignedVideoImage(task, 1, token, options), image(1));
  for (const changed of [null, { ...task, id: "other" }, { ...task, accountId: "other" }, { ...task, submissionTag: "b".repeat(64) },
    { ...task, input: { ...task.input, referenceImages: [image(3)] } }]) {
    assert.equal(verifySignedVideoImage(changed, 1, token, options), null);
  }
  const assetToken = new URL(createSignedAssetUrl("f".repeat(32), options)).searchParams.get("token");
  for (const bad of ["", token + "a", null, assetToken]) assert.equal(verifySignedVideoImage(task, 1, bad, options), null);
  assert.equal(verifySignedVideoImage(task, 2, token, options), null);
  assert.equal(verifySignedVideoImage(task, 1, token, { ...options, now: options.now + 7200000 }), null);
  assert.equal(verifySignedVideoImage(task, 1, token, { ...options, secret: "another" }), null);
  assert.throws(() => createSignedVideoImageUrl(task, 1, { ...options, baseUrl: "http://studio.example" }));
  assert.throws(() => createSignedVideoImageUrl(task, 3, options));
  assert.throws(() => createSignedVideoImageUrl(task, 1, { ...options, secret: "" }));
});

test("MoMA submits compact URLs for staged first frames and ordered reference images without changing Ark", async () => {
  for (const first of [true, false]) {
    let current = first ? { ...task, input: { ...task.input, referenceImages: [], firstFrameImage: image(0) } } : task;
    let payload;
    const report = await runVolcanoVideoTask({
      task: current, getTask: () => current, patchTask: (_, patch) => (current = { ...current, ...patch }),
      safetyIdentifier: current.submissionTag,
      loadFirstFrameDataUrl: (_, slot) => createSignedVideoImageUrl(current, slot, options),
      payloadFor: (...args) => volcanoVideoPayloadFor(...args, CME_VIDEO_MODELS),
      client: { createTask: async body => { payload = body; return { id: "remote", status: "succeeded", content: {video_url:"https://video.example/a.mp4"} }; } },
      storeResult: async () => "/result.mp4",
    });
    assert.equal(report.status, "done", report.error);
    assert.ok(Buffer.byteLength(JSON.stringify(payload)) < 2000);
    assert.equal(payload.safety_identifier, task.submissionTag);
    const images = payload.content.filter(item => item.type === "image_url");
    assert.deepEqual(images.map(i => i.role), first ? ["first_frame"] : ["reference_image", "reference_image"]);
    const urls = images.map(i => i.image_url.url);
    assert.deepEqual(urls, (first ? [0] : [1,2]).map(slot => createSignedVideoImageUrl(current, slot, options)));
    assert.throws(() => volcanoVideoPayloadFor(current.input, "", first ? urls[0] : "", first ? [] : urls));
    const inline = "data:image/png;base64,YQ==";
    assert.doesNotThrow(() => volcanoVideoPayloadFor(current.input, "", first ? inline : "", first ? [] : [inline, inline]));
  }
  assert.throws(() => volcanoVideoPayloadFor(task.input, "", "", ["file:///a","https://example.com/b"], [], CME_VIDEO_MODELS));
});

test("MoMA signed links are redacted when echoed in an upstream error", async () => {
  const link = createSignedVideoImageUrl(task, 1, options);
  const client = createVolcanoVideoClient({ apiKey:"test-credential", fetchImpl:async () => ({
    ok:false, status:400, json:async () => ({ error:{ message:"Bad image " + link } }),
  }) });
  await assert.rejects(client.createTask({}), e => e.message.includes("Bad image") && !e.message.includes(new URL(link).searchParams.get("token")));
});

test("timeouts distinguish interrupted upload, missing receipt and status checks", async () => {
  const client = createVolcanoVideoClient({ apiKey: "test-only", timeoutMs: 240000, fetchImpl: async (_, { timings, body }) => {
    timings.connectedMs = 20;
    if (body === "{}") timings.uploadedMs = 22;
    throw Object.assign(new Error("timeout"), { name: "AbortError" });
  } });
  await assert.rejects(client.createTask({ model:"sample" }), /传输素材超时（240 秒）/);
  await assert.rejects(client.createTask({}), /等待上游提交回执超时（240 秒）/);
  await assert.rejects(client.recentTasks(), /查询上游状态超时（15 秒）/);
});
