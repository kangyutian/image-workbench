import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";
import { CME_VIDEO_MODELS } from "./volcanoVideo.mjs";
import { videoCostForOwner, videoEstimatePricing } from "./volcanoCosts.mjs";

const { outputFiles } = buildSync({ entryPoints: ["src/lib/volcanoVideoEstimate.ts"], bundle: true, write: false, format: "esm" });
const { estimateVideo, sumEstimates } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const user = { accountId: "one", role: "user", modules: ["official-video"] };
const base = "doubao-seedance-2.0", pro = "doubao-seedance-2.5";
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
  assert.deepEqual(Object.keys(caps.estimatePricing.rates), [base, pro]);
  assert.deepEqual(Object.keys(caps.estimatePricing.rates[pro]), ["480p", "720p", "1080p"]);
  assert.equal(caps.estimatePricing.payBps, 4000);
});

test("estimated fixed output matches post-generation pricing, with the discount applied once", () => {
  for (const [model, resolution, duration, references, tokens] of [
    [base, "720p", 4, [], 87300],
    [base, "720p", 15, [{ type: "image" }], 324900],
    [pro, "1080p", 15, [{ type: "image" }, { type: "image" }], 731025],
    [pro, "1080p", 15, [video], 1217025],
    [pro, "720p", 7, [], 152100],
  ]) {
    const input = { model, modelId: model, resolution, duration, references };
    const amount = videoCostForOwner({ input, accountId: user.accountId, status: "done", volcanoCredential: { provider: "cme" },
      providerUsage: { completion_tokens: tokens, total_tokens: tokens } }, user, 4000, "");
    assert.ok(amount > 0);
    const result = estimate(input);
    assert.equal(result.minMicroCny, amount);
    assert.equal(result.maxMicroCny, amount);
  }
});

test("reference video duration accounts for multiple clips, the short clip minimum and unknown lengths", () => {
  const refs = { references: [video] };
  assert.equal(estimate(refs, [{ ...asset, durationSeconds: 2 }]).minMicroCny, 1217025 * 92 * 0.4);
  const both = estimate({ references: [video, { ...video, assetId: "second" }] }, [asset, { ...asset, id: "second", durationSeconds: 4 }]);
  assert.equal(both.minMicroCny, (29 * 24 + 1) * 2025 * 92 * 0.4);
  assert.equal(estimate(refs, []), null);
  assert.equal(estimate({ references: [{ type: "video", url: "https://example.org/video" }] }), null);
  assert.equal(estimate(refs, [{ ...asset, durationSeconds: 31 }]), null);
});

test("smart duration and adaptive ratio use ranges, incomplete batches never show a partial total", () => {
  const range = estimate({ model: base, duration: -1, resolution: "720p" });
  assert.equal(range.minMicroCny, 87300 * 92 * 0.4);
  assert.equal(range.maxMicroCny, 324900 * 92 * 0.4);
  const adaptive = estimate({ ratio: "adaptive" });
  assert.ok(adaptive.minMicroCny <= estimate().minMicroCny && adaptive.maxMicroCny > estimate().maxMicroCny);
  assert.equal(estimate({ ratio: "3:4" }).minMicroCny, estimate({ ratio: "4:3" }).minMicroCny);
  assert.equal(estimate({ resolution: "480p" }).minMicroCny, Math.round(361 * 854 * 480 / 1024) * 140 * 4000 / 10000);
  const fixed = estimate();
  assert.deepEqual(sumEstimates([range, fixed]), {
    minMicroCny: range.minMicroCny + fixed.minMicroCny, maxMicroCny: range.maxMicroCny + fixed.maxMicroCny,
  });
  assert.equal(sumEstimates([fixed, null]), null);
  assert.equal(estimate({ model: base, duration: 30 }), null);
  assert.equal(estimateVideo(draft, { ...caps, estimatePricing: undefined }, []), null);
  assert.equal(estimateVideo(draft, { ...caps, configured: false }, []), null);
});
