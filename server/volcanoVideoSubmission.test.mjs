import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";

// Run the actual client code in memory, including on Node 20 without native TS support.
async function loadClient(entry) {
  const { outputFiles } = buildSync({ entryPoints: [entry], bundle: true, write: false, format: "esm" });
  return import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
}

const api = await loadClient("src/lib/volcanoVideoApi.ts");
const id = "submission_test_001";
const input = {
  model: "doubao-seedance-2.0", prompt: "镜头推近", ratio: "9:16", duration: 5, resolution: "720p",
  generateAudio: true, referenceImages: [], references: [],
};
const task = { id: "task1", kind: "video", status: "queued", createdAt: "2026-01-02T00:00:00Z", input, results: [], error: "" };

test("the caller's stable submission ID and exact input reach both POSTs", async t => {
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/workbench/volcano-video/tasks");
    assert.equal(init.method, "POST");
    bodies.push(init.body);
    return Response.json({ task });
  });
  await api.createVolcanoVideoTask(input, id);
  await api.createVolcanoVideoTask(input, id);
  assert.deepEqual(JSON.parse(bodies[0]), { ...input, idempotencyKey: id });
  assert.equal(bodies[0], bodies[1]);
});

test("a broken success response cannot acknowledge a billable task", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ task: {} }));
  await assert.rejects(api.createVolcanoVideoTask(input, id));
});

test("only HTTP 404 means absent, lookup failures and malformed responses stay uncertain", async t => {
  const replies = [Response.json({ task }), new Response(null, { status: 404 }), new Response(null, { status: 503 }), Response.json({})];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/workbench/volcano-video/submissions/submission_test_001");
    assert.equal(init.method || "GET", "GET");
    return replies.shift();
  });
  assert.deepEqual(await api.lookupVolcanoVideoSubmission(id), task);
  assert.equal(await api.lookupVolcanoVideoSubmission(id), null);
  await assert.rejects(api.lookupVolcanoVideoSubmission(id));
  await assert.rejects(api.lookupVolcanoVideoSubmission(id));
});

const loadDrafts = () => loadClient("src/lib/volcanoVideoDrafts.ts");
const draft = { ...input, id, staged: [] };

test("upstream checks post only to the selected task and preserve 409 diagnostics", async t => {
  let checks = 0;
  t.mock.method(globalThis, "fetch", async (path, init) => {
    assert.equal(path, "/workbench/volcano-video/tasks/t%2F1/reconcile");
    assert.equal(init.method, "POST");
    if (!checks++) return Response.json({ message: "上游暂未确认" }, { status: 409 });
    return Response.json({ task, message: "已核对" });
  });
  await assert.rejects(api.reconcileVolcanoVideoTask("t/1"), /上游暂未确认/);
  assert.deepEqual(await api.reconcileVolcanoVideoTask("t/1"), { task, message: "已核对" });
});

test("a gateway timeout reconciles by ID without a second POST", async t => {
  const { runVideoSubmission } = await loadDrafts();
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push([init.method || "GET", url]);
    return init.method === "POST" ? new Response(null, { status: 504 }) : Response.json({ task });
  });
  const checkpoints = [];
  const result = await runVideoSubmission(draft, "submit", async next => { checkpoints.push(next); return true; });
  assert.deepEqual(result, task);
  assert.equal(checkpoints[0].pending, "unknown");
  assert.deepEqual(calls, [
    ["POST", "/workbench/volcano-video/tasks"],
    ["GET", "/workbench/volcano-video/submissions/submission_test_001"],
  ]);
});

test("no POST without a durable checkpoint or with an unresolved submission", async t => {
  const { runVideoSubmission } = await loadDrafts();
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ task }));
  await runVideoSubmission(draft, "submit", async () => false);
  await runVideoSubmission({ ...draft, pending: "unknown" }, "submit", async () => true);
  await runVideoSubmission({ ...draft, pending: "unknown" }, "replay", async () => true);
  assert.equal(fetch.mock.callCount(), 0);
});

test("explicit rejection of expired staging preserves local originals for a fresh upload", async t => {
  const { runVideoSubmission } = await loadDrafts();
  const original = new Blob(["photo"], { type: "image/png" });
  const staged = [{ fileName: "test.png", mimeType: original.type, size: original.size, stagedUploadId: "expired" }];
  let saved;
  t.mock.method(globalThis, "fetch", async () => Response.json({ message: "暂存图片不可用或已经被其他任务使用，请重新上传。" }, { status: 400 }));
  await runVideoSubmission({ ...draft, referenceImages: [original], staged }, "submit", async next => { saved = next; return true; });
  assert.equal(saved.pending, undefined);
  assert.match(saved.error, /重新上传/);
  assert.deepEqual(saved.staged, []);
  assert.equal(saved.referenceImages[0], original);
});

test("removal protects directly named references and renumbers only later mentions of the same type", async () => {
  const { renumberMentions } = await loadDrafts();
  assert.equal(renumberMentions("@图片10 @视频2 @音频1 图片 2", "image", 1, -1), "@图片9 @视频2 @音频1 图片 1");
  assert.equal(renumberMentions("@视频2 @视频3", "video", 2, -1), null);
  assert.equal(renumberMentions("@图片1 @图片2 @图片6", "image", 2, 2, 2), "@图片1 @图片4 @图片6");
});

test("a conflicting submission does not acknowledge another tab's task",async t=>{
  const {runVideoSubmission}=await loadDrafts();
  const requests=[];
  let saved;
  t.mock.method(globalThis,"fetch",async (path,init)=>{
    requests.push(path);
    assert.equal(init.headers["X-Workbench-Account"],"original");
    return init.method==="POST" ? Response.json({message:"提交编号冲突"},{status:409}) : Response.json({task});
  });
  const result=await runVideoSubmission(draft,"submit",async next=>{saved=next;return true},()=>true,"original");
  assert.equal(result,null);
  assert.equal(requests.length,1);
  assert.notEqual(saved.id,draft.id);
  assert.equal(saved.prompt,draft.prompt);
  assert.equal(saved.pending,undefined);
});
