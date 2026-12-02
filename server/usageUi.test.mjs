import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/AuthenticatedApp.tsx", import.meta.url), "utf8");

test("admin usage page distinguishes reconciled WaveSpeed costs from video token usage", () => {
  assert.match(source, /WaveSpeed 已对账费用/);
  assert.match(source, /火山视频用量：/);
  assert.match(source, /WaveSpeed Billing/);
  assert.match(source, /火山方舟视频.*token 用量/);
  assert.match(source, /model\.providerTokens/);
  assert.doesNotMatch(source, /生成结果与 WaveSpeed 实际扣费/);
});
