import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/AuthenticatedApp.tsx", import.meta.url), "utf8");
const apiSource = readFileSync(new URL("../src/authApi.ts", import.meta.url), "utf8");

test("admin usage page distinguishes reconciled WaveSpeed costs from video token usage", () => {
  assert.match(source, /WaveSpeed 已对账费用/);
  assert.match(source, /火山视频用量：/);
  assert.match(source, /WaveSpeed Billing/);
  assert.match(source, /火山方舟视频.*token 用量/);
  assert.match(source, /model\.providerTokens/);
  assert.doesNotMatch(source, /生成结果与 WaveSpeed 实际扣费/);
});

test("admin usage UI filters official video and renders per-account time buckets", () => {
  assert.match(source, /aria-label="统计模块"/);
  assert.match(source, /火山视频用量明细/);
  assert.match(source, /account\.timeSeries/);
  assert.match(apiSource, /module=.*encodeURIComponent/);
});
