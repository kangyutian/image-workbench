import assert from "node:assert/strict";
import test from "node:test";
import { normalizeUsageModule, normalizeUsageRange, summarizeUsage } from "./usageStats.mjs";

test("summarizes active zero-usage accounts and retains deleted-account ledger rows", () => {
  const summary = summarizeUsage({
    trackingStartedAt: "2026-08-10T00:00:00.000Z",
    lastSyncedAt: "2026-08-10T01:00:00.000Z",
    pendingSyncCount: 1,
    users: [
      { accountId: "account-alice", username: "alice", role: "user" },
      { accountId: "account-zero", username: "zero", role: "user" },
    ],
    entries: [
      {
        owner: "alice",
        accountId: "account-alice",
        kind: "image",
        modelId: "grok-2-image",
        status: "done",
        resultCount: 2,
        amountUsd: 0.12,
        billingSync: { status: "complete" },
      },
      {
        owner: "alice",
        accountId: "account-alice",
        kind: "video",
        modelId: "seedance-2-fast-image-to-video",
        status: "error",
        resultCount: 0,
        amountUsd: 0.25,
        billingSync: { status: "pending" },
      },
      {
        owner: "deleted-user",
        accountId: "account-deleted",
        kind: "image",
        modelId: "grok-2-image",
        status: "done",
        resultCount: 1,
        amountUsd: 0.07,
        billingSync: { status: "complete" },
      },
    ],
  });

  assert.deepEqual(summary.totals, {
    taskCount: 3,
    imageTaskCount: 2,
    videoTaskCount: 1,
    successCount: 2,
    failureCount: 1,
    resultCount: 3,
    providerTokens: 0,
    reviewTokens: 0, unknownTokenCount: 0, billingPendingCount: 1, billingFailedCount: 0,
    amountUsd: 0.44,
  });
  assert.equal(summary.accounts.find((account) => account.username === "zero").taskCount, 0);
  assert.equal(summary.accounts.find((account) => account.username === "deleted-user").status, "deleted");
  assert.equal(summary.accounts.find((account) => account.username === "alice").billingPendingCount, 1);
  assert.equal(summary.accounts.find((account) => account.username === "alice").billingFailedCount, 0);
  assert.deepEqual(summary.accounts.find((account) => account.username === "alice").models, [
    { kind: "image", modelId: "grok-2-image", taskCount: 1, successCount: 1, failureCount: 0, resultCount: 2, providerTokens: 0, amountUsd: 0.12, billingPendingCount: 0, billingFailedCount: 0 },
    { kind: "video", modelId: "seedance-2-fast-image-to-video", taskCount: 1, successCount: 0, failureCount: 1, resultCount: 0, providerTokens: 0, amountUsd: 0.25, billingPendingCount: 1, billingFailedCount: 0 },
  ]);
});

test("keeps deleted and recreated same-name accounts separate by account ID", () => {
  const summary = summarizeUsage({
    trackingStartedAt: "2026-08-10T00:00:00.000Z",
    users: [{ accountId: "account-new", username: "same-name", role: "user" }],
    entries: [
      { accountId: "account-old", owner: "same-name", kind: "image", modelId: "old-model", status: "done", resultCount: 1, amountUsd: 0.12, billingSync: { status: "complete" } },
      { accountId: "account-new", owner: "same-name", kind: "video", modelId: "new-model", status: "done", resultCount: 1, amountUsd: 0.23, billingSync: { status: "complete" } },
    ],
  });

  assert.equal(summary.accounts.length, 2);
  assert.equal(summary.accounts.find((account) => account.accountId === "account-old").status, "deleted");
  assert.equal(summary.accounts.find((account) => account.accountId === "account-old").amountUsd, 0.12);
  assert.equal(summary.accounts.find((account) => account.accountId === "account-new").status, "active");
  assert.equal(summary.accounts.find((account) => account.accountId === "account-new").amountUsd, 0.23);
});

test("filters usage by local date and buckets tasks and billing by day", () => {
  const summary = summarizeUsage({
    trackingStartedAt: "2026-08-01T00:00:00.000Z",
    range: { from: "2026-08-02", to: "2026-08-02", groupBy: "day" },
    users: [{ accountId: "account-alice", username: "alice", role: "user" }],
    entries: [
      {
        owner: "alice", accountId: "account-alice", kind: "image", modelId: "grok-2-image",
        createdAt: "2026-08-02T02:00:00.000Z", status: "done", resultCount: 2,
        amountUsd: 0.99, billingRecords: [{ uuid: "bill-in", predictionId: "p-in", price: 0.12, createdAt: "2026-08-02T03:00:00.000Z" }],
        predictionIds: ["p-in"], billingSync: { status: "complete" },
      },
      {
        owner: "alice", accountId: "account-alice", kind: "video", modelId: "seedance",
        createdAt: "2026-08-01T15:00:00.000Z", status: "done", resultCount: 1,
        amountUsd: 0.25, billingRecords: [{ uuid: "bill-out", predictionId: "p-out", price: 0.25, createdAt: "2026-08-03T16:00:00.000Z" }],
        predictionIds: ["p-out"], billingSync: { status: "complete" },
      },
    ],
  });

  assert.deepEqual(summary.range, { from: "2026-08-02", to: "2026-08-02", groupBy: "day" });
  assert.equal(summary.totals.taskCount, 1);
  assert.equal(summary.totals.amountUsd, 0.12);
  assert.deepEqual(summary.timeSeries, [{
    key: "2026-08-02", label: "2026-08-02", taskCount: 1, imageTaskCount: 1, videoTaskCount: 0,
    successCount: 1, failureCount: 0, resultCount: 2, providerTokens: 0, amountUsd: 0.12,
  }]);
});

test("normalizes valid usage ranges and rejects invalid date filters", () => {
  assert.deepEqual(normalizeUsageRange({ from: "2026-08-01", to: "2026-08-31", groupBy: "month" }), { from: "2026-08-01", to: "2026-08-31", groupBy: "month" });
  assert.throws(() => normalizeUsageRange({ from: "2026-08-32", to: "2026-08-31" }), /开始日期不能晚于结束日期|日期必须/);
  assert.throws(() => normalizeUsageRange({ from: "2026-08-31", to: "2026-08-01" }), /开始日期不能晚于结束日期/);
});

test("aggregates provider token usage on the task date in Beijing time", () => {
  const summary = summarizeUsage({
    trackingStartedAt: "2026-08-01T00:00:00.000Z",
    range: { from: "2026-08-02", to: "2026-08-02", groupBy: "day" },
    entries: [{ owner: "alice", kind: "video", modelId: "seedance", createdAt: "2026-08-01T16:01:00.000Z", status: "done", providerTokens: 420, billingRecords: [], billingSync: { status: "complete" } }],
  });
  assert.equal(summary.totals.providerTokens, 420);
  assert.equal(summary.timeSeries[0].providerTokens, 420);
  assert.equal(summary.accounts[0].models[0].providerTokens, 420);
  assert.equal(summary.totals.amountUsd, 0);
});

test("filters official video usage and returns time buckets for every account", () => {
  const summary = summarizeUsage({
    trackingStartedAt: "2026-12-01T00:00:00.000Z",
    range: { from: "2026-12-01", to: "2026-12-02", groupBy: "day" },
    module: "official-video",
    users: [
      { accountId: "account-alice", username: "alice", role: "user" },
      { accountId: "account-bob", username: "bob", role: "user" },
    ],
    entries: [
      { owner: "alice", accountId: "account-alice", kind: "video", provider: "volcano-official", modelId: "doubao-seedance-2.5", createdAt: "2026-12-01T02:00:00.000Z", status: "done", providerTokens: 120, billingRecords: [], billingSync: { status: "complete" } },
      { owner: "alice", accountId: "account-alice", kind: "video", provider: "volcano-official", modelId: "doubao-seedance-2.0-mini", createdAt: "2026-12-02T02:00:00.000Z", status: "error", providerTokens: 30, billingRecords: [], billingSync: { status: "complete" } },
      { owner: "alice", accountId: "account-alice", kind: "image", provider: "wavespeed", modelId: "image-2", createdAt: "2026-12-02T04:00:00.000Z", status: "done", providerTokens: 9000, billingRecords: [], billingSync: { status: "complete" } },
      { owner: "bob", accountId: "account-bob", kind: "video", provider: "volcano-official", modelId: "doubao-seedance-2.5-flash", createdAt: "2026-12-02T05:00:00.000Z", status: "done", providerTokens: 80, billingRecords: [], billingSync: { status: "complete" } },
    ],
  });

  assert.equal(summary.module, "official-video");
  assert.equal(summary.totals.providerTokens, 200);
  assert.equal(summary.totals.reviewTokens, 30);
  const alice = summary.accounts.find((account) => account.username === "alice");
  const bob = summary.accounts.find((account) => account.username === "bob");
  assert.equal(alice.providerTokens, 120);
  assert.equal(alice.reviewTokens, 30);
  assert.equal(bob.providerTokens, 80);
  assert.deepEqual(alice.timeSeries.map(({ key, taskCount, providerTokens }) => ({ key, taskCount, providerTokens })), [
    { key: "2026-12-01", taskCount: 1, providerTokens: 120 },
    { key: "2026-12-02", taskCount: 1, providerTokens: 0 },
  ]);
  assert.deepEqual(bob.timeSeries.map(({ key, taskCount, providerTokens }) => ({ key, taskCount, providerTokens })), [
    { key: "2026-12-01", taskCount: 0, providerTokens: 0 },
    { key: "2026-12-02", taskCount: 1, providerTokens: 80 },
  ]);
  assert.deepEqual(alice.models.map((model) => model.modelId), ["doubao-seedance-2.5", "doubao-seedance-2.0-mini"]);
});

test("rejects unsupported usage module filters", () => {
  assert.throws(() => normalizeUsageModule("not-a-module"), /模块筛选无效/);
});

test("exposes only local references for unresolved charges and uncertain video results", () => {
  const usage=summarizeUsage({entries:[
    {taskId:"x",owner:"alice",status:"done",modelId:"a",billingSync:{status:"unresolved"},createdAt:"2026-12-10T00:00:00Z",predictionIds:["private"]},
    {taskId:"y",owner:"alice",provider:"volcano-official",status:"error",modelId:"b",providerTokens:10,createdAt:"2026-12-10T00:00:00Z"},
  ]});
  assert.deepEqual(usage.accounts[0].exceptions.map(e=>e.taskId),["x","y"]);
  assert.equal(usage.totals.billingFailedCount,1);
  assert.ok(!JSON.stringify(usage).includes("private"));
});

test("a confirmed generation with an interrupted local save has known usage",()=>{
  const entry={owner:"alice",accountId:"account-alice",taskId:"movie",kind:"video",provider:"volcano-official",modelId:"doubao-seedance-2.5",
    createdAt:"2026-12-01T02:00:00.000Z",status:"error",providerSucceeded:true,providerTokens:1234,billingRecords:[]};
  const summary=summarizeUsage({entries:[entry],module:"official-video",users:[{accountId:"account-alice",username:"alice",role:"user"}]});
  assert.equal(summary.totals.providerTokens,1234);
  assert.equal(summary.totals.reviewTokens,0);
  assert.equal(summary.accounts[0].exceptions?.length||0,0);
});

test("volcano billing start excludes pre-launch usage in all ranges without changing other providers", () => {
  const old={owner:"alice",accountId:"a",taskId:"test",status:"done",kind:"video",provider:"volcano-official",
    providerTokens:100,createdAt:"2026-09-10T15:59:59.999Z",billingRecords:[]};
  const options={volcanoBillingFrom:"2026-09-11",entries:[old,{...old,taskId:"live",createdAt:"2026-09-10T16:00:00Z",providerTokens:20},
    {...old,taskId:"other",provider:"wavespeed",providerTokens:0,kind:"image",amountUsd:3}]};
  const total=summarizeUsage(options);
  assert.equal(total.totals.providerTokens,20);
  assert.equal(total.totals.taskCount,2);
  assert.equal(total.totals.amountUsd,3);
  const volcano=summarizeUsage({...options,module:"official-video",range:{from:"2026-09-10",to:"2026-09-11",groupBy:"day"}});
  assert.equal(volcano.volcanoBillingFrom,options.volcanoBillingFrom);
  assert.equal(volcano.totals.taskCount,1);
  assert.deepEqual(volcano.timeSeries.map(row=>row.providerTokens),[0,20]);
  assert.deepEqual(volcano.accounts[0].timeSeries.map(row=>row.taskCount),[0,1]);
});
