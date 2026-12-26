import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";

function invalidStore() {
  return new Error("MCP 幂等记录损坏，请先核对并恢复数据。");
}

function validate(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) throw invalidStore();
  // Before reservations were introduced the store contained response snapshots only.
  if (record.status !== undefined || record.fingerprint !== undefined) {
    if (typeof record.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(record.fingerprint)
      || typeof record.reservedId !== "string" || !record.reservedId) throw invalidStore();
    if (record.status === "pending" && record.response === undefined) return record;
    if (record.status !== "completed") throw invalidStore();
  } else if (typeof record.taskId === "string" && record.taskId) {
    return record;
  }
  const response = record.response;
  const id = response?.task_id || response?.suite_id || response?.upload_id;
  if (typeof id !== "string" || !id) throw invalidStore();
  return record;
}

function row(key, record) {
  // Encode the legacy NUL separator before using the key as SQLite TEXT.
  return { id: JSON.stringify(key), accountId: key.split("\0", 1)[0], record };
}

export class McpIdempotencyStore {
  constructor({ file, database }) {
    this.file = file;
    this.database = database;
    if (database) {
      this.rows = database.transaction(() => database.collection(basename(file), "id", () => ({
        items: Object.entries(this.read()).map(([key, record]) => row(key, record)),
      })));
      // collection.get() conflates a missing row with a corrupted JSON null payload.
      this.find = database.db.prepare("SELECT payload FROM records WHERE collection = ? AND id = ?");
    } else {
      this.read();
    }
  }

  key(owner, idempotencyKey) {
    const accountId = String(owner?.accountId || owner?.username || "").trim();
    if (!accountId || accountId.includes("\0") || !String(idempotencyKey || "").trim()) throw invalidStore();
    return `${accountId}\u0000${String(idempotencyKey || "").trim()}`;
  }

  read() {
    let records;
    try {
      records = JSON.parse(readFileSync(this.file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT" && !this.hadFile) return {};
      throw invalidStore();
    }
    if (!records || typeof records !== "object" || Array.isArray(records)) throw invalidStore();
    for (const [key, record] of Object.entries(records)) {
      const separator = key.indexOf("\0");
      if (separator <= 0 || separator === key.length - 1) throw invalidStore();
      validate(record);
    }
    this.hadFile = true;
    return records;
  }

  get(owner, idempotencyKey) {
    const key = this.key(owner, idempotencyKey);
    if (!this.rows) return this.read()[key] ?? null;
    const id = JSON.stringify(key);
    const stored = this.find.get(basename(this.file), id);
    if (!stored) return null;
    const payload = JSON.parse(stored.payload);
    if (payload?.id !== id || payload.accountId !== key.split("\0", 1)[0]) throw invalidStore();
    return validate(payload.record);
  }

  // The read and conditional write must be synchronous and in the same transaction.
  change(owner, idempotencyKey, update) {
    const key = this.key(owner, idempotencyKey);
    if (this.rows) {
      return this.database.transaction(() => {
        const previous = this.get(owner, idempotencyKey);
        const record = update(previous);
        if (record === previous) return previous;
        if (record === null) this.rows.remove(JSON.stringify(key));
        else this.rows.put(row(key, record));
        return previous;
      });
    }

    // File-only installations use an exclusive temporary file as the writer lock.
    // Never remove another writer's file or update an in-memory cache before rename.
    const directory = dirname(this.file);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = this.file + ".tmp";
    let fd = openSync(temporary, "wx", 0o600);
    let renamed = false;
    try {
      const records = this.read();
      const previous = records[key] ?? null;
      const record = update(previous);
      if (record === previous) return previous;
      if (record === null) delete records[key];
      else records[key] = record;
      writeFileSync(fd, JSON.stringify(records) + "\n");
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(temporary, this.file);
      renamed = true;
      this.hadFile = true;
      if (process.platform !== "win32") {
        const dir = openSync(directory, "r");
        try { fsyncSync(dir); } finally { closeSync(dir); }
      }
      return previous;
    } finally {
      if (fd !== undefined) closeSync(fd);
      if (!renamed) unlinkSync(temporary);
    }
  }

  reserve(owner, idempotencyKey, record) {
    return this.change(owner, idempotencyKey, previous => previous ?? validate(record));
  }

  complete(owner, idempotencyKey, pending, response) {
    const previous = this.change(owner, idempotencyKey, current => {
      if (current?.reservedId !== pending.reservedId || current.fingerprint !== pending.fingerprint) throw invalidStore();
      if (current.status === "completed") return current;
      return validate({ ...current, status: "completed", response });
    });
    return previous.response ?? response;
  }

  put(owner, idempotencyKey, record) {
    this.change(owner, idempotencyKey, () => validate(record));
    return structuredClone(record);
  }

  remove(owner, idempotencyKey) {
    return Boolean(this.change(owner, idempotencyKey, () => null));
  }
}
