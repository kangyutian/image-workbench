import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";

function clone(value) { return JSON.parse(JSON.stringify(value)); }

export class TaskStore {
  constructor({ file, database }) {
    this.file = file;
    if (database) this.rows = database.collection(basename(file), "id", () => ({ items: this.read() }));
    else this.tasks = this.read();
  }

  read() {
    if (!existsSync(this.file)) return [];
    const parsed = JSON.parse(readFileSync(this.file, "utf8"));
    if (!Array.isArray(parsed?.tasks) || parsed.tasks.some(row => !row?.id)) throw new Error("任务文件格式错误");
    return parsed.tasks;
  }

  write(tasks) {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = this.file + ".tmp";
    writeFileSync(temporary, JSON.stringify({ version: 1, tasks }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    renameSync(temporary, this.file);
    this.tasks = tasks;
  }

  list(accountId) {
    if (this.rows) return this.rows.list(accountId);
    return clone(accountId ? this.tasks.filter(item => item.accountId === accountId) : this.tasks);
  }

  get(id) {
    if (!id) return null;
    if (this.rows) return this.rows.get(id);
    return clone(this.tasks.find(item => item.id === id) || null);
  }

  create(input) {
    if (!input.id || this.get(input.id)) throw new Error("任务 ID 无效或已存在。");
    const task = { ...clone(input), createdAt: input.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
    if (this.rows) this.rows.put(task);
    else this.write([...this.tasks,task]);
    return clone(task);
  }

  patch(id, changes) {
    const current = this.get(id);
    if (!current) return null;
    const task = { ...current, ...clone(changes), id, updatedAt: new Date().toISOString() };
    if (this.rows) this.rows.put(task);
    else this.write(this.tasks.map(item=>item.id === id ? task : item));
    return clone(task);
  }

  remove(id) {
    const current = this.get(id);
    if (!current) return null;
    if (this.rows) this.rows.remove(id);
    else this.write(this.tasks.filter(item=>item.id !== id));
    return current;
  }
}
