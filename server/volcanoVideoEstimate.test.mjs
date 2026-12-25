import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";
import { CME_VIDEO_MODELS } from "./volcanoVideo.mjs";
import { videoCostForOwner, videoEstimatePricing } from "./volcanoCosts.mjs";

const { outputFiles } = buildSync({ entryPoints: ["src/lib/volcanoVideoEstimate.ts"], bundle: true, write: false, format: "esm" });
const { estimateVideo, sumEstimates } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const user = { accountId: "one", role: "user", modules: ["official-video"] };
const base = "doubao-seedance-2.0", pro = "doubao-seedance-2.5", flash = "doubao-seedance-2.5-flash";
const caps = {
  configured: true, provider: "cme",
  models: Object.entries(CME_VIDEO_MODELS).filter(([, m]) => m.apiModelId).map(([id, model]) => ({ id, ...model })),
  estimatePricing: videoEstimatePricing(user, "cme", CME_VIDEO_MODELS, "4000"),
};
const draft = { model: pro, ratio: "9:16", resolution: "1080p", duration: 15, references: [] };
const video = { type: "video", assetId: "clip" };
const asset = { id: "clip", kind: "video", durationSeconds: 10.08 };
const estimate = (change = {}, assets = [asset]) => estimateVideo({ ...draft, ...change }, caps, assets);

test("expose pricing only for a permitted MoMA account and active model resolutions", () => {
  const price = (actor, provider = "cme", rate = "5000") => videoEstimatePricing(actor, provider, CME_VIDEO_MODELS, rate);
  assert.equal(price({ ...user, volcanoCostAccess: "none" }), undefined);
  assert.equal(price({ ...user, modules: [] }), undefined);
  assert.equal(price(user, "ark"), undefined);
  assert.equal(price(user, "cme", "bad"), undefined);
  assert.deepEqual(Object.keys(caps.estimatePricing.rates), [base, pro, flash]);
  assert.deepEqual(caps.estimatePricing.rates[flash], { "480p": [92, 56], "720p": [92, 56] });
  assert.deepEqual(Object.keys(caps.estimatePricing.rates[pro]), ["480p", "720p", "1080p"]);
  assert.equal(caps.estimatePricing.payBps, 4000);
});

test("Flash quotes use 2.5 pixel sizes and apply the MoMA discount once for each input type", () => {
  const flashCaps = { ...caps, estimatePricing: videoEstimatePricing(user, "cme", CME_VIDEO_MODELS, "3650") };
  const quote = (resolution, references = []) => estimateVideo(
    { ...draft, model: flash, resolution, references }, flashCaps, [{ ...asset, durationSeconds: 5 }]);
  assert.equal(quote("1080p"), null);
  assert.equal(quote("480p").minTokens, 15 * 854 * 480 * 24 / 1024);
  assert.equal(quote("720p").minMicroCny, 10879920);
  assert.equal(quote("720p", [video]).minMicroCny, 8830080);
  const task = { input: { ...draft, model: flash, modelId: flash, resolution: "720p" },
    providerTaskId: "flash-task", accountId: user.accountId, status: "done",
    volcanoCredential: { provider: "cme" }, providerUsage: { completion_tokens: 324000 } };
  assert.equal(videoCostForOwner(task, user, 3650, ""), quote("720p").minMicroCny);
});

test("quotes use 24 frames per second, image-only pricing and a single discount", () => {
  for (const [model, resolution, duration, references, tokens, microCny] of [
    [base, "720p", 4, [], 86400, 3179520],
    [base, "720p", 15, [{ type: "image" }], 324000, 11923200],
    [pro, "1080p", 15, [{ type: "image" }, { type: "image" }], 729000, 44906400],
    [pro, "1080p", 15, [video], 1218888, 44855078.4],
    [pro, "720p", 7, [], 151200, 8467200],
  ]) {
    const result = estimate({ model, resolution, duration, references });
    assert.equal(result.minMicroCny, microCny);
    assert.equal(result.maxMicroCny, microCny);
    assert.equal(result.minTokens, tokens);
    assert.equal(result.maxTokens, tokens);
  }
});

test("a successful task uses the provider's completion count even when it exceeds the quote", () => {
  const task = { input: { ...draft, modelId: pro }, accountId: user.accountId, status: "done",
    volcanoCredential: { provider: "cme" }, providerUsage: { completion_tokens: 731025, total_tokens: 800000 } };
  assert.equal(estimate().minMicroCny, 44906400);
  assert.equal(videoCostForOwner(task, user, 4000, ""), 45031140);
});

test("video inputs add their exact combined length without a floor, rounding or extra frames", () => {
  const refs = { references: [video] };
  assert.equal(estimate(refs, [{ ...asset, durationSeconds: 2 }]).minMicroCny, 30404160);
  const both = estimate({ references: [video, { ...video, assetId: "second" }] }, [asset, { ...asset, id: "second", durationSeconds: 4 }]);
  assert.equal(both.minMicroCny, 52008998.4);
  assert.equal(both.minTokens, 1413288);
  assert.equal(estimate(refs, []), null);
  assert.equal(estimate({ references: [{ type: "video", url: "https://example.org/video" }] }), null);
  assert.equal(estimate(refs, [{ ...asset, durationSeconds: 31 }]), null);
});

test("smart duration and adaptive ratio use ranges, incomplete batches never show a partial total", () => {
  const range = estimate({ model: base, duration: -1, resolution: "720p" });
  assert.equal(range.minMicroCny, 3179520);
  assert.equal(range.maxMicroCny, 11923200);
  const adaptive = estimate({ ratio: "adaptive" });
  assert.ok(adaptive.minMicroCny <= estimate().minMicroCny && adaptive.maxMicroCny > estimate().maxMicroCny);
  assert.equal(estimate({ ratio: "3:4" }).minMicroCny, estimate({ ratio: "4:3" }).minMicroCny);
  assert.equal(estimate({ resolution: "480p" }).minMicroCny, 8070300);
  const fixed = estimate();
  assert.deepEqual(sumEstimates([range, fixed]), {
    minMicroCny: 48085920, maxMicroCny: 56829600,
  });
  assert.equal(sumEstimates([fixed, null]), null);
  assert.equal(estimate({ model: base, duration: 30 }), null);
  assert.equal(estimateVideo(draft, { ...caps, estimatePricing: undefined }, []), null);
  assert.equal(estimateVideo(draft, { ...caps, configured: false }, []), null);
});
