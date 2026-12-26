import assert from "node:assert/strict";
import test from "node:test";
import { createVolcanoVideoClient } from "./volcanoVideo.mjs";
import { runVolcanoVideoTask } from "./volcanoVideoWorker.mjs";

const videoResult = (name) => ({ id: "remote", status: "succeeded", content: { video_url: `https://videos.example/${name}.mp4` } });

function runFixture({ changes, client, storeResult, findExistingSubmission, onWait, maxRuntimeMs }) {
  let task = { id: "local", status: "queued", input: { prompt: "A shot of a cup" }, ...changes };
  const states = [];
  const waits = [];
  const report = runVolcanoVideoTask({
    task,
    client,
    findExistingSubmission,
    storeResult,
    getTask: () => task,
    patchTask: (_id, patch) => {
      task = { ...task, ...patch };
      states.push(task);
      return task;
    },
    pollIntervalMs: 0,
    maxRuntimeMs,
    wait: async ms => {
      waits.push(ms);
      onWait?.(task, ms);
    },
  });
  return { report, states, waits };
}

test("publishes success only after the provider video is stored", async () => {
  const { report, states } = runFixture({
    client: { createTask: async () => videoResult("new") },
    storeResult: async () => "/saved/local.mp4",
  });
  assert.equal((await report).resultUrl, "/saved/local.mp4");
  assert.ok(states.filter(({ status }) => status === "done").every(({ results }) => results?.length === 1));
});

test("refreshes a recoverable task's video URL even beyond the original polling deadline", async () => {
  let queried = 0;
  const { report } = runFixture({
    changes: {
      providerTaskId: "remote",
      providerResponse: videoResult("expired"),
      providerStatus: "succeeded",
      submissionStartedAt: "2026-01-01T00:00:00Z",
      resumeAvailable: true,
    },
    client: {
      createTask: async () => assert.fail("Recovery must not create a new provider task"),
      getTask: async (id) => {
        assert.equal(id, "remote");
        queried++;
        return videoResult("refreshed");
      },
    },
    storeResult: async (_id, url) => {
      assert.equal(url, "https://videos.example/refreshed.mp4");
      return "/saved/local.mp4";
    },
  });
  assert.equal((await report).status, "done");
  assert.equal(queried, 1);
});

test("marks upstream gateway failures as uncertain to prevent a duplicate generation", async () => {
  const { report, states } = runFixture({
    client: { createTask: async () => { throw Object.assign(new Error("Gateway timeout"), { statusCode: 504 }); } },
    storeResult: async () => assert.fail("No result was returned"),
  });
  assert.equal((await report).submissionUncertain, true);
  assert.equal(states.at(-1).retryable, false);
});

test("a lost receipt recovers the tagged task via GET, with one submission even on a missing ID", async () => {
  for (const noId of [true, false]) {
    const calls = [];
    const { report, states } = runFixture({
      changes: { submissionTag: "unique" },
      client: {
        createTask: async () => { calls.push("create"); if (noId) return {}; throw new Error("timeout"); },
        getTask: async id => { calls.push("get " + id); return videoResult("recovered"); },
      },
      findExistingSubmission: async task => {
        calls.push("check " + task.submissionTag);
        assert.ok(task.submissionStartedAt);
        return "remote";
      },
      storeResult: async () => "/saved/local.mp4",
    });
    assert.equal((await report).status, "done");
    assert.deepEqual(calls, ["create", "check unique", "get remote"]);
    assert.equal(states.at(-1).submissionUncertain, false);
  }
});

test("no exact match or a failed lookup leaves automatic and manual resubmission locked", async () => {
  for (const fail of [true, false]) {
    let submitted = 0, checked = 0;
    const { report, states } = runFixture({
      changes: { submissionTag: "unique" },
      client: { createTask: async () => { submitted++; throw new Error("timeout"); } },
      findExistingSubmission: async () => { checked++; if (fail) throw new Error("offline"); return null; },
    });
    assert.equal((await report).submissionUncertain, true);
    assert.equal(states.at(-1).retryable, false);
    assert.equal(checked, 1);
    assert.equal(submitted, 1);
  }
});

test("transient GET failures back off on the original ID and reset after a valid status", async () => {
  const calls = [];
  const replies = [
    new Error("ECONNRESET"), Object.assign(new Error("busy"), { statusCode: 429 }),
    { status: "running" }, Object.assign(new Error("gateway"), { status: 503 }), videoResult("ready"),
  ];
  const { report, states, waits } = runFixture({
    client: {
      createTask: async () => { calls.push("POST"); return { id: "remote" }; },
      getTask: async id => {
        calls.push("GET " + id);
        const reply = replies.shift();
        if (reply instanceof Error) throw reply;
        return reply;
      },
    },
    storeResult: async () => "/saved/local.mp4",
  });
  assert.equal((await report).status, "done");
  assert.deepEqual(calls, ["POST", ...Array(5).fill("GET remote")]);
  assert.deepEqual(waits, [0, 1000, 2000, 0, 1000]);
  assert.ok(states.every(task => task.status !== "error"));
});

test("malformed successful GET bodies share the retry budget, even on a late resume", async () => {
  const methods = [];
  const replies = [new Response("<html>"), Response.json({}), Response.json({ status: "succeeded" }), Response.json(videoResult("ready"))];
  const client = createVolcanoVideoClient({
    apiKey: "test-only", fetchImpl: async (_, options) => {
      methods.push(options.method);
      return replies.shift();
    },
  });
  const { report, states, waits } = runFixture({
    changes: { providerTaskId: "remote", resumeAvailable: true, submissionStartedAt: "2000-01-01T00:00:00Z" },
    client, storeResult: async () => "/saved/local.mp4",
  });
  assert.equal((await report).status, "done");
  assert.deepEqual(waits, [1000, 2000, 4000]);
  assert.deepEqual(methods, Array(4).fill("GET"));
  assert.ok(states.every(task => task.providerStatus === "succeeded"));
});

test("persistent query failures preserve the last valid receipt and can resume without a POST", async () => {
  for (const bad of [null, [], {}, { status: "unknown" }, { status: "completed", video_url: " " },
    { id: "other", status: "failed" }, Object.assign(new Error("timeout"), { statusCode: 408 })]) {
    const receipt = { status: "running", usage: { total_tokens: 7 } };
    const calls = [];
    const client = {
      createTask: async () => { calls.push("POST"); return { id: "duplicate" }; },
      getTask: async id => {
        calls.push(id);
        if (calls.length > 4) return videoResult("later");
        if (bad instanceof Error) throw bad;
        return bad;
      },
    };
    const storeResult = async () => "/saved/local.mp4";
    const { report, states, waits } = runFixture({
      changes: { providerTaskId: "remote", providerStatus: "running", providerResponse: receipt, resumeAvailable: true },
      client, storeResult,
    });
    assert.equal((await report).status, "error");
    const interrupted = states.at(-1);
    assert.equal(interrupted.resumeAvailable, true);
    assert.equal(interrupted.retryable, false);
    assert.equal(interrupted.providerTaskId, "remote");
    assert.equal(interrupted.providerResponse, receipt);
    assert.match(interrupted.warning, /恢复查询/);
    assert.deepEqual(waits, [1000, 2000, 4000]);
    const resumed = runFixture({ changes: { ...interrupted, status: "queued" }, client, storeResult });
    assert.equal((await resumed.report).status, "done");
    assert.equal(resumed.states.at(-1).resumeAvailable, false);
    assert.deepEqual(calls, Array(5).fill("remote"));
  }
});

test("a permanent query rejection is resumable without automatic retries", async () => {
  const { report, states, waits } = runFixture({
    changes: { providerTaskId: "remote", resumeAvailable: true },
    client: { getTask: async () => { throw Object.assign(new Error("forbidden"), { statusCode: 403 }); } },
  });
  assert.equal((await report).status, "error");
  assert.equal(states.at(-1).resumeAvailable, true);
  assert.equal(states.at(-1).retryable, false);
  assert.deepEqual(waits, []);
});

test("cancellation during GET backoff stops before another request", async () => {
  let queries = 0;
  const { report } = runFixture({
    changes: { providerTaskId: "remote", resumeAvailable: true },
    client: { getTask: async () => { queries++; throw new Error("ECONNRESET"); } },
    onWait: task => { task.status = "cancel_requested"; },
  });
  const cancelled = await report;
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.resumeAvailable, false);
  assert.equal(queries, 1);
});

test("normal GET backoff stops at the original runtime limit", async t => {
  let now = Date.now(), queries = 0;
  t.mock.method(Date, "now", () => now);
  const { report, waits } = runFixture({
    changes: { providerTaskId: "remote" }, maxRuntimeMs: 500,
    client: { getTask: async () => { queries++; throw new Error("timeout"); } },
    onWait: (_, ms) => { now += ms; },
  });
  assert.equal((await report).resumeAvailable, true);
  assert.equal(queries, 1);
  assert.deepEqual(waits, [0, 500]);
});

test("resumed polling clears the interruption and honors a confirmed provider failure", async () => {
  const replies = [{ status: "running" }, { status: "failed", error: { message: "rejected" } }];
  const { report, states } = runFixture({
    changes: { providerTaskId: "remote", resumeAvailable: true, error: "timeout", warning: "interrupted" },
    client: { getTask: async () => replies.shift() },
  });
  assert.equal((await report).status, "error");
  assert.equal(states[0].status, "running");
  assert.equal(states[0].error, "");
  assert.equal(states[0].resumeAvailable, false);
  assert.equal(states.at(-1).error, "rejected");
  assert.equal(states.at(-1).retryable, true);
  assert.equal(states.at(-1).resumeAvailable, false);
});

test("a failed save is recovered with a fresh GET, without submitting again", async () => {
  const calls = [];
  const client = {
    createTask: async () => { calls.push("POST"); return videoResult("truncated"); },
    getTask: async id => { calls.push("GET " + id); return videoResult("repaired"); },
  };
  const storeResult = async (_, url) => {
    if (url.endsWith("truncated.mp4")) throw new Error("Incomplete video");
    return "/saved/local.mp4";
  };
  const { report, states } = runFixture({ client, storeResult });
  assert.equal((await report).status, "error");
  const failed = states.at(-1);
  assert.equal(failed.providerTaskId, "remote");
  assert.equal(failed.retryable, false);
  assert.equal(failed.resumeAvailable, true);
  assert.ok(!failed.results?.length);
  const resumed = runFixture({ changes: { ...failed, status: "queued" }, client, storeResult });
  assert.equal((await resumed.report).resultUrl, "/saved/local.mp4");
  assert.deepEqual(calls, ["POST", "GET remote"]);
});
