import { DatabaseSync } from "node:sqlite";
import { mkdirSync, existsSync, chmodSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Single writer service. Only read JSON while importing a collection for the
// first time. The marker distinguishes a clean install from a lost database.
export class WorkbenchDatabase {
  constructor(file, { atomicStartup = false } = {}) {
    mkdirSync(dirname(file), { recursive:true, mode:0o700 });
    const marker = file + ".ready";
    if (existsSync(marker) && !existsSync(file)) throw new Error("工作台数据库丢失，请先从备份恢复。");
    const db = this.db = new DatabaseSync(file);
    chmodSync(file,0o600);
    try {
      if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw new Error("工作台数据库校验失败。");
      if (existsSync(marker) && db.prepare("PRAGMA user_version").get().user_version !== 1) throw new Error("工作台数据库版本异常。");
      db.exec(`PRAGMA busy_timeout=5000;
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS collections (name TEXT PRIMARY KEY, metadata TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS records (
          collection TEXT NOT NULL, id TEXT NOT NULL, owner TEXT, payload TEXT NOT NULL CHECK(json_valid(payload)),
          PRIMARY KEY(collection,id)
        );
        CREATE INDEX IF NOT EXISTS account_records ON records(collection,owner);
        PRAGMA user_version=1;`);
      this.marker = marker;
      if (atomicStartup) {
        db.exec("BEGIN IMMEDIATE");
        this.writing = true;
        this.starting = true;
      } else this.finishStartup();
    } catch (error) {
      db.close();
      throw error;
    }
  }

  finishStartup() {
    if (this.starting) {
      this.db.exec("COMMIT");
      this.writing = false;
      this.starting = false;
    }
    if (!existsSync(this.marker)) writeFileSync(this.marker,"v1\n",{flag:"wx",mode:0o600});
  }

  transaction(action) {
    if (this.writing) return action();
    this.db.exec("BEGIN IMMEDIATE");
    this.writing = true;
    try {
      const result = action();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.writing = false;
    }
  }

  collection(name, idKey, initial) {
    const db = this.db;
    const metadata = db.prepare("SELECT metadata FROM collections WHERE name=?");
    const save = db.prepare("INSERT INTO records(collection,id,owner,payload) VALUES(?,?,?,?) ON CONFLICT(collection,id) DO UPDATE SET owner=excluded.owner,payload=excluded.payload");
    const find = db.prepare("SELECT payload FROM records WHERE collection=? AND id=?");
    const rows = db.prepare("SELECT payload FROM records WHERE collection=? ORDER BY rowid");
    const owned = db.prepare("SELECT payload FROM records WHERE collection=? AND owner=? ORDER BY rowid");
    const remove = db.prepare("DELETE FROM records WHERE collection=? AND id=?");
    const update = db.prepare("INSERT INTO collections(name,metadata) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET metadata=excluded.metadata");
    const put = item => {
      if (!item[idKey]) throw new Error("缺少存储记录 ID");
      save.run(name,item[idKey],item.accountId || null,JSON.stringify(item));
    };
    const write = (items, meta) => this.transaction(() => {
      for (const item of items) put(item);
      update.run(name,JSON.stringify(meta));
    });
    if (!metadata.get(name)) {
      const { items, meta = {} } = initial();
      if (items.length !== new Set(items.map(item=>item[idKey])).size) throw new Error(name + " 存在重复 ID");
      write(items,meta);
    }
    return {
      put, write,
      get: id => JSON.parse(find.get(name,id)?.payload || "null"),
      list: account => (account ? owned.all(name,account) : rows.all(name)).map(row=>JSON.parse(row.payload)),
      remove: id => remove.run(name,id),
      metadata: () => JSON.parse(metadata.get(name).metadata),
    };
  }

  close() { if (this.starting) this.db.exec("ROLLBACK"); this.db.close(); }
}
