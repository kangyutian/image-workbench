import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { McpIdempotencyStore } from "./mcpIdempotency.mjs";
import { WorkbenchDatabase } from "./workbenchDatabase.mjs";

const owner = { accountId: "service:codex-mcp" };
const key = "create_image_task:request-1234";

function tempFiles(t) {
  const root = mkdtempSync(join(tmpdir(), "workbench-mcp-idempotency-"));
  const databases = [];
  t.after(() => {
    for (const database of databases) database.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    file: join(root, "idempotency.json"),
    connect() {
      const database = new WorkbenchDatabase(join(root, "workbench.sqlite"));
      databases.push(database);
      return database;
    },
  };
}

test("malformed JSON or records must not reset deduplication or be imported as empty", t => {
  const { file, connect } = tempFiles(t);
  const database = connect();
  for (const data of ["{", "[]", "null", '{"bad":{}}', JSON.stringify({ ["acct\0" + key]: { response: null } })]) {
    writeFileSync(file, data);
    assert.throws(() => new McpIdempotencyStore({ file }), /幂等/);
    assert.throws(() => new McpIdempotencyStore({ file, database }), /幂等/);
    assert.equal(readFileSync(file, "utf8"), data);
  }
});

test("two file stores retain each other's writes and refuse to overwrite newly corrupt data", t => {
  const { file } = tempFiles(t);
  const first = new McpIdempotencyStore({ file });
  const other = new McpIdempotencyStore({ file });
  first.put(owner, key, { taskId: "task-1" });
  other.put(owner, "different", { taskId: "task-2" });
  assert.deepEqual(other.get(owner, key), { taskId: "task-1" });
  assert.deepEqual(first.get(owner, "different"), { taskId: "task-2" });
  writeFileSync(file, "{");
  assert.throws(() => first.put(owner, key, { taskId: "replacement" }), /幂等/);
  assert.equal(readFileSync(file, "utf8"), "{");
});

test("a key with a trailing NUL cannot make the file unreadable for every other key", t => {
  const { file } = tempFiles(t);
  const first = new McpIdempotencyStore({ file });
  first.put(owner, key, { taskId: "first" });
  first.put(owner, key + "\0", { taskId: "second" });
  const reopened = new McpIdempotencyStore({ file });
  assert.deepEqual(reopened.get(owner, key), { taskId: "first" });
  assert.deepEqual(reopened.get(owner, key + "\0"), { taskId: "second" });
});

test("corrupt SQLite payloads cannot be mistaken for unused keys", t => {
  const { file, connect } = tempFiles(t);
  const database = connect();
  const store = new McpIdempotencyStore({ file, database });
  store.put(owner, key, { taskId: "first" });
  for (const payload of ["null", "{}", '{"record":{"taskId":"wrong"}}']) {
    database.db.prepare("UPDATE records SET payload = ?").run(payload);
    assert.throws(() => store.reserve(owner, key, { taskId: "second" }), /幂等/);
    assert.equal(database.db.prepare("SELECT payload FROM records").get().payload, payload);
  }
});

test("SQLite imports legacy records once and keeps keys distinct across connections", t => {
  const { file, connect } = tempFiles(t);
  const legacy = { response: { task_id: "legacy" }, createdAt: "2026-01-01T00:00:00Z" };
  const data = JSON.stringify({ ["service:codex-mcp\0" + key]: legacy });
  writeFileSync(file, data);
  const first = new McpIdempotencyStore({ file, database: connect() });
  const second = new McpIdempotencyStore({ file, database: connect() });
  assert.deepEqual(first.get(owner, key), legacy);
  first.put(owner, "new", { taskId: "task-2" });
  assert.deepEqual(second.get(owner, "new"), { taskId: "task-2" });
  assert.deepEqual(second.get(owner, key), legacy);
  assert.equal(second.remove(owner, key), true);
  assert.equal(first.get(owner, key), null);
  assert.equal(readFileSync(file, "utf8"), data);
  const reopened = new McpIdempotencyStore({ file, database: connect() });
  assert.equal(reopened.get(owner, key), null);
  assert.deepEqual(reopened.get(owner, "new"), { taskId: "task-2" });
});

test("persists idempotency records by account and key", () => {
  const directory = mkdtempSync(join(tmpdir(), "workbench-mcp-idempotency-"));
  const file = join(directory, "idempotency.json");
  try {
    const first = new McpIdempotencyStore({ file });
    first.put({ accountId: "service:codex-mcp" }, "request-1234", { taskId: "task-1", tool: "create_image_task" });

    const second = new McpIdempotencyStore({ file });
    assert.deepEqual(second.get({ accountId: "service:codex-mcp" }, "request-1234"), { taskId: "task-1", tool: "create_image_task" });
    assert.equal(second.get({ accountId: "other" }, "request-1234"), null);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("replaces an existing account key atomically", () => {
  const directory = mkdtempSync(join(tmpdir(), "workbench-mcp-idempotency-"));
  const file = join(directory, "idempotency.json");
  try {
    const store = new McpIdempotencyStore({ file });
    const owner = { accountId: "service:codex-mcp" };
    store.put(owner, "request-1234", { taskId: "task-1" });
    store.put(owner, "request-1234", { taskId: "task-2" });
    assert.deepEqual(store.get(owner, "request-1234"), { taskId: "task-2" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
