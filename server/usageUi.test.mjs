import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/AuthenticatedApp.tsx", import.meta.url), "utf8");
const apiSource = readFileSync(new URL("../src/authApi.ts", import.meta.url), "utf8");

test("admin usage page distinguishes reconciled WaveSpeed costs from video token usage", () => {
  assert.match(source, /WaveSpeed 已对账费用/);
  assert.match(source, /火山视频用量：/);
  assert.match(source, /WaveSpeed Billing/);
  assert.match(source, /火山视频.*token 用量/);
  assert.match(source, /model\.providerTokens/);
  assert.doesNotMatch(source, /生成结果与 WaveSpeed 实际扣费/);
});

test("admin usage UI filters official video and renders per-account time buckets", () => {
  assert.match(source, /aria-label="统计模块"/);
  assert.match(source, /火山视频用量明细/);
  assert.match(source, /account\.timeSeries/);
  assert.match(apiSource, /module=.*encodeURIComponent/);
});

test("account access, key assignment, and verification are distinct admin operations", () => {
  const keys = readFileSync(new URL("../src/VolcanoAccountKeyAction.tsx", import.meta.url), "utf8");
  assert.match(keys, /绑定已有 Key/);
  assert.match(keys, /expectedBindingId/);
  assert.match(keys, /验证当前 Key/);
  assert.match(keys, /解除绑定/);
  assert.match(source,/reviewTokens/);
  assert.match(source,/unknownTokenCount/);
  assert.match(source,/createUser\(username, password, role, modules/);
  assert.doesNotMatch(source,/专业版|const activeUsers = users.length/);
});
