import assert from "node:assert/strict";
import test from "node:test";
import { runVolcanoVideoTask } from "./volcanoVideoWorker.mjs";

const videoResult = (name) => ({ id: "remote", status: "succeeded", content: { video_url: `https://videos.example/${name}.mp4` } });

function runFixture({ changes, client, storeResult }) {
  let task = { id: "local", status: "queued", input: { prompt: "A shot of a cup" }, ...changes };
  const states = [];
  const report = runVolcanoVideoTask({
    task,
    client,
    storeResult,
    getTask: () => task,
    patchTask: (_id, patch) => {
      task = { ...task, ...patch };
      states.push(task);
      return task;
    },
    pollIntervalMs: 0,
    wait: async () => {},
  });
  return { report, states };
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
