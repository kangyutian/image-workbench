import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { McpIdempotencyStore } from "./mcpIdempotency.mjs";
import { TaskStore } from "./taskStore.mjs";
import { WorkbenchDatabase } from "./workbenchDatabase.mjs";
import { createMcpOperations } from "./mcpOperations.mjs";

function fixture() {
  const owner = { username: "codex-mcp", accountId: "service:codex-mcp", role: "service" };
  const idempotency = new Map();
  const created = [];
  const queued = [];
  const deps = {
    owner,
    idempotency: {
      get: (_owner, key) => idempotency.get(`${owner.accountId}:${key}`) || null,
      put: (_owner, key, value) => idempotency.set(`${owner.accountId}:${key}`, value),
    },
    capabilities: () => ({ image: ["nano-banana-2"], video: ["seedance-2-image-to-video"] }),
    resolveMediaRef: async (ref) => ref.media_id ? { stagedUploadId: ref.media_id, fileName: "input.png", mimeType: "image/png" } : { dataUrl: ref.url, fileName: "remote.png", mimeType: "image/png" },
    createTask: async (input) => {
      const task = { id: `task-${created.length + 1}`, status: "queued", kind: input.kind, input };
      created.push(task);
      return task;
    },
    enqueue: (task) => queued.push(task),
    publicTask: (task) => task,
  };
  return { deps, created, queued };
}

test("maps MCP image models and references to the existing image task shape", async () => {
  const { deps, created, queued } = fixture();
  const operations = createMcpOperations(deps);
  const result = await operations.createImageTask({
    idempotency_key: "image-request-1",
    model: "nano-banana-2",
    prompt: "white product photo",
    images: [{ media_id: "upload-1" }],
    count: 2,
    aspect_ratio: "4:5",
    resolution: "2k",
  });

  assert.equal(result.task_id, "task-1");
  assert.equal(created[0].input.provider, "nanobanana");
  assert.equal(created[0].input.nanoModel, "nano-banana-2");
  assert.equal(created[0].input.images[0].stagedUploadId, "upload-1");
  assert.deepEqual(queued.map((task) => task.id), ["task-1"]);
});

test("maps GPT Image 2.5 Sunburst MCP requests to image2", async () => {
  const { deps, created, queued } = fixture();
  const operations = createMcpOperations(deps);

  await operations.createImageTask({
    idempotency_key: "image-25-request",
    model: "gpt-image-2.5-sunburst",
    prompt: "premium product photo",
    images: [],
  });

  assert.equal(created[0].input.provider, "image2");
  assert.equal(created[0].input.nanoModel, "gpt-image-2.5-sunburst");
  assert.deepEqual(queued.map((task) => task.id), ["task-1"]);
});

test("returns the original task for a repeated idempotency key", async () => {
  const { deps, created, queued } = fixture();
  const operations = createMcpOperations(deps);
  const input = { idempotency_key: "image-request-2", model: "nano-banana-2", prompt: "same request", images: [] };
  const first = await operations.createImageTask(input);
  const second = await operations.createImageTask(input);
  assert.deepEqual(second, first);
  assert.equal(created.length, 1);
  assert.equal(queued.length, 1);
});

const imageRequest = { idempotency_key: "concurrent-image-1", model: "image2", prompt: "same request" };

function tempDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), "mcp-operations-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("separate MCP sessions join the same in-flight creation and reject different parameters", async () => {
  const { deps, created, queued } = fixture();
  const send = (input) => createMcpOperations({ ...deps }).createImageTask(input);
  const input = { ...imageRequest, options: { settings: { a: 1, b: [1, 2] } } };
  const [first, second, conflict] = await Promise.allSettled([
    send(input),
    send({ ...imageRequest, options: { settings: { b: [1, 2], a: 1 } } }),
    send({ ...imageRequest, options: { settings: { a: 1, b: [2, 1] } } }),
  ]);
  assert.equal(created.length, 1);
  assert.deepEqual(queued.map(task => task.id), ["task-1"]);
  assert.equal(first.value.task_id, "task-1");
  assert.deepEqual(second, first);
  assert.equal(conflict.reason?.statusCode, 409);
  assert.match(conflict.reason.message, /参数/);
  assert.deepEqual(await send(input), first.value);
});

test("the same key is independent across accounts and tools, but rejects changed arguments after restart", async t => {
  const { deps, created } = fixture();
  const file = join(tempDirectory(t), "idempotency.json");
  const session = (accountId) => createMcpOperations({
    ...deps, owner: { accountId }, idempotency: new McpIdempotencyStore({ file }),
  });
  const first = await session("one").createImageTask(imageRequest);
  assert.equal((await session("two").createImageTask(imageRequest)).task_id, "task-2");
  assert.equal((await session("one").createVideoTask(imageRequest)).task_id, "task-3");
  assert.deepEqual(await session("one").createImageTask(imageRequest), first);
  await assert.rejects(session("one").createImageTask({ ...imageRequest, prompt: "different" }), { statusCode: 409 });
  assert.equal(created.length, 3);
});

test("a new process finds the persisted task if the creator exits before returning its response", async t => {
  const root = tempDirectory(t);
  const file = join(root, "mcp-idempotency.json");
  const db = join(root, "workbench.sqlite");
  const tasks = join(root, "tasks.json");
  const owner = { accountId: "service:codex-mcp" };
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { WorkbenchDatabase } from "./workbenchDatabase.mjs";
    import { TaskStore } from "./taskStore.mjs";
    import { McpIdempotencyStore } from "./mcpIdempotency.mjs";
    import { createMcpOperations } from "./mcpOperations.mjs";
    const { file, db, tasks, owner, input } = JSON.parse(process.argv[1]);
    const database = new WorkbenchDatabase(db);
    const store = new TaskStore({ file: tasks, database });
    await createMcpOperations({
      owner, idempotency: new McpIdempotencyStore({ file, database }),
      createTask(input, owner, reservedId) {
        store.create({ id: reservedId || "untracked", accountId: owner.accountId, input, kind: "image", status: "queued" });
        process.exit(71);
      },
    }).createImageTask(input);
  `, JSON.stringify({ file, db, tasks, owner, input: imageRequest })], {
    cwd: new URL(".", import.meta.url), encoding: "utf8", timeout: 10000,
  });
  assert.equal(child.status, 71, child.stderr);
  const database = new WorkbenchDatabase(db);
  try {
    const store = new TaskStore({ file: tasks, database });
    const [original] = store.list(owner.accountId);
    const operations = createMcpOperations({
      owner, idempotency: new McpIdempotencyStore({ file, database }),
      getTask: ({ taskId, owner }) => store.list(owner.accountId).find(task => task.id === taskId),
      createTask: () => assert.fail("restarted request created a second task"),
      enqueue: () => assert.fail("the scheduler recovers queued tasks on startup"),
    });
    const recovered = await operations.createImageTask(imageRequest);
    assert.equal(recovered.task_id, original.id);
    await assert.rejects(operations.createImageTask({ ...imageRequest, count: 2 }), { statusCode: 409 });
    store.patch(original.id, { status: "running" });
    assert.deepEqual(await operations.createImageTask(imageRequest), recovered);
  } finally {
    database.close();
  }
});

test("an unknown create outcome stays reserved on disk and is never automatically resubmitted", async t => {
  const { deps, created } = fixture();
  const file = join(tempDirectory(t), "idempotency.json");
  const first = createMcpOperations({
    ...deps, idempotency: new McpIdempotencyStore({ file }),
    createTask: async () => { throw new Error("interrupted"); },
  });
  await assert.rejects(first.createImageTask(imageRequest), /interrupted/);
  const reopened = createMcpOperations({ ...deps, idempotency: new McpIdempotencyStore({ file }) });
  await assert.rejects(reopened.createImageTask(imageRequest), { statusCode: 409, message: /核对/ });
  assert.equal(created.length, 0);
});

test("a legacy response with no parameter digest cannot authorize another creation or an unverified replay", async t => {
  const { deps, created } = fixture();
  deps.idempotency = new McpIdempotencyStore({ file: join(tempDirectory(t), "idempotency.json") });
  deps.idempotency.put(deps.owner, "create_image_task:concurrent-image-1", {
    response: { task_id: "legacy" }, createdAt: "2026-01-01T00:00:00Z",
  });
  await assert.rejects(createMcpOperations(deps).createImageTask(imageRequest), { statusCode: 409, message: /核对/ });
  assert.equal(created.length, 0);
});

test("suite creation and both retry tools recover the reserved task through owner-scoped lookups", async t => {
  const { deps, queued } = fixture();
  const file = join(tempDirectory(t), "idempotency.json");
  const tasks = new Map();
  const interrupted = (id, suiteId) => {
    tasks.set(id, { id, suiteId, status: "queued", kind: suiteId ? "suite" : "image" });
    throw new Error("interrupted");
  };
  const session = () => createMcpOperations({
    ...deps, idempotency: new McpIdempotencyStore({ file }),
    createProductSuite: (_, owner, reservedId) => interrupted(`suite-${reservedId}`, reservedId),
    retryProductSuiteSlot: ({ suiteId, reservedId }) => interrupted(reservedId, suiteId),
    retryTask: ({ reservedId }) => interrupted(reservedId),
    getTask: ({ taskId, owner }) => owner.accountId === deps.owner.accountId && tasks.get(taskId),
    getProductSuite: ({ suiteId, owner }) => owner.accountId === deps.owner.accountId && { id: suiteId, status: "queued" },
  });
  for (const [method, args] of [
    ["createProductSuite", { product_image: { media_id: "product" } }],
    ["retryProductSuiteSlot", { suite_id: "existing-suite", slot: "model-front" }],
    ["retryTask", { task_id: "source" }],
  ]) {
    const input = { idempotency_key: "same-key-for-three-tools", ...args };
    await assert.rejects(session()[method](input), /interrupted/);
    const recovered = await session()[method](input);
    assert.ok(recovered.task_id);
    assert.equal(recovered.task_id, [...tasks.keys()].at(-1));
    if (method === "createProductSuite") assert.equal(recovered.task_id, `suite-${recovered.suite_id}`);
    if (method === "retryProductSuiteSlot") assert.equal(recovered.suite_id, "existing-suite");
  }
  assert.equal(tasks.size, 3);
  assert.equal(queued.length, 0);
});

test("another SQLite connection cannot start a second task while creation is pending", async t => {
  const root = tempDirectory(t);
  const file = join(root, "mcp-idempotency.json");
  const db = join(root, "workbench.sqlite");
  const a = new WorkbenchDatabase(db);
  const b = new WorkbenchDatabase(db);
  const { deps, created } = fixture();
  const first = new McpIdempotencyStore({ file, database: a });
  const other = new McpIdempotencyStore({ file, database: b });
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const active = createMcpOperations({
    ...deps, idempotency: first,
    createTask: async (input) => {
      started.resolve();
      await finish.promise;
      return deps.createTask(input);
    },
  }).createImageTask(imageRequest);
  const session = createMcpOperations({ ...deps, idempotency: other });
  try {
    await started.promise;
    await assert.rejects(session.createImageTask(imageRequest), { statusCode: 409, message: /核对/ });
    await assert.rejects(session.createImageTask({ ...imageRequest, count: 3 }), { statusCode: 409, message: /参数/ });
    finish.resolve();
    const response = await active;
    assert.deepEqual(await session.createImageTask(imageRequest), response);
    assert.equal(created.length, 1);

    // Both initial reads miss before either session has finished resolving media.
    const next = { ...imageRequest, idempotency_key: "concurrent-image-2" };
    const results = await Promise.allSettled([
      createMcpOperations({ ...deps, idempotency: first }).createImageTask(next),
      session.createImageTask(next),
    ]);
    assert.equal(created.length, 2);
    assert.equal(results.filter(result => result.value?.task_id === "task-2").length, 1);
    assert.equal(results.filter(result => result.reason?.statusCode === 409).length, 1);
  } finally {
    finish.resolve();
    await active;
    a.close();
    b.close();
  }
});

test("a failed reservation prevents creation and a failed completion never clears the reservation", async t => {
  const root = tempDirectory(t);
  const database = new WorkbenchDatabase(join(root, "workbench.sqlite"));
  const file = join(root, "mcp-idempotency.json");
  const { deps, created } = fixture();
  const session = () => createMcpOperations({ ...deps, idempotency: new McpIdempotencyStore({ file, database }) });
  try {
    const ops = session();
    database.db.exec("PRAGMA query_only = ON");
    await assert.rejects(ops.createImageTask(imageRequest));
    assert.equal(created.length, 0);
    database.db.exec(`PRAGMA query_only = OFF;
      CREATE TRIGGER fail_update BEFORE UPDATE ON records BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
    await assert.rejects(ops.createImageTask(imageRequest), /write failed/);
    assert.equal(created.length, 1);
    database.db.exec("DROP TRIGGER fail_update");
    await assert.rejects(session().createImageTask(imageRequest), { statusCode: 409 });
    assert.equal(created.length, 1);
  } finally {
    database.close();
  }
});

test("failed media resolution can be retried without consuming the key or claiming media twice", async t => {
  const { deps, created } = fixture();
  deps.idempotency = new McpIdempotencyStore({ file: join(tempDirectory(t), "idempotency.json") });
  const input = { ...imageRequest, images: [{ media_id: "upload-1" }] };
  const unavailable = createMcpOperations({ ...deps, resolveMediaRef: () => { throw new Error("not ready"); } });
  await assert.rejects(unavailable.createImageTask(input), /not ready/);
  const first = await createMcpOperations(deps).createImageTask(input);
  assert.deepEqual(await unavailable.createImageTask(input), first);
  assert.equal(created.length, 1);
});

test("maps video frame and motion references without waiting for generation", async () => {
  const { deps, created, queued } = fixture();
  const operations = createMcpOperations(deps);
  await operations.createVideoTask({
    idempotency_key: "video-request-1",
    model: "seedance-2-image-to-video",
    prompt: "slow camera move",
    first_frame: { media_id: "first" },
    end_frame: { url: "https://example.com/end.png" },
    duration: 5,
  });

  assert.equal(created[0].input.kind, "video");
  assert.equal(created[0].input.modelId, "seedance-2-image-to-video");
  assert.equal(created[0].input.referenceImages.length, 2);
  assert.equal(created[0].input.referenceImages[0].stagedUploadId, "first");
  assert.equal(created[0].input.referenceImages[1].dataUrl, "https://example.com/end.png");
  assert.deepEqual(queued.map((task) => task.id), ["task-1"]);
});

test("maps product suite model reference and independent appearance selectors", async () => {
  const { deps, created, queued } = fixture();
  deps.createProductSuite = async (input) => {
    const suite = { id: "suite-1", status: "queued", input, items: [] };
    const task = { id: "suite-task-1", status: "queued", kind: "suite", input };
    created.push(task);
    return { suite, task };
  };
  deps.publicSuite = (suite) => suite;
  const operations = createMcpOperations(deps);

  const result = await operations.createProductSuite({
    idempotency_key: "suite-request-1",
    product_image: { media_id: "product-1" },
    model_reference_image: { media_id: "model-1" },
    model: "image2",
    gender: "female",
    body_type: "balanced",
    age_range: "25-35",
    hair_style: "long-wavy",
    hair_color: "blonde",
    skin_tone: "fair",
    model_appearance: "black",
  });

  assert.equal(result.suite_id, "suite-1");
  assert.equal(created[0].input.model, "image2");
  assert.equal(created[0].input.modelReferenceImage.stagedUploadId, "model-1");
  assert.equal(created[0].input.hairColor, "blonde");
  assert.equal(created[0].input.ageRange, "25-35");
  assert.equal(created[0].input.hairStyle, "long-wavy");
  assert.equal(created[0].input.skinTone, "fair");
  assert.equal(created[0].input.modelAppearance, "black");
  assert.deepEqual(queued.map((task) => task.id), ["suite-task-1"]);
});

test("maps multiple product suite reference images", async () => {
  const { deps, created, queued } = fixture();
  deps.createProductSuite = async (input) => {
    const suite = { id: "suite-multi", status: "queued", input, items: [] };
    const task = { id: "suite-task-multi", status: "queued", kind: "suite", input };
    created.push(task);
    return { suite, task };
  };
  deps.publicSuite = (suite) => suite;
  const operations = createMcpOperations(deps);

  await operations.createProductSuite({
    idempotency_key: "suite-request-multi",
    product_images: [{ media_id: "product-front" }, { media_id: "product-side" }, { media_id: "product-back" }],
  });

  assert.deepEqual(created[0].input.images.map((image) => image.stagedUploadId), ["product-front", "product-side", "product-back"]);
  assert.deepEqual(queued.map((task) => task.id), ["suite-task-multi"]);
});
