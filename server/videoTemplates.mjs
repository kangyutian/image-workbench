import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const copy = (value) => JSON.parse(JSON.stringify(value));
const visible = (record, user) => Boolean(user?.accountId && (user.role === "admin" || record.accountId === user.accountId || record.shared));
const manageable = (record, user) => Boolean(user?.accountId && (user.role === "admin" || record.accountId === user.accountId));

export class VideoTemplateStore {
  constructor({ file }) {
    this.file = file;
    if (!existsSync(file)) this.items = [];
    else {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (!Array.isArray(parsed.templates)) throw new Error("样片模板数据无效。");
      this.items = parsed.templates;
    }
  }

  persist() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, templates: this.items }, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  create({ name, task, assetIds = [], references = [], shared = false }, actor) {
    const title = String(name || "").trim().slice(0, 120);
    if (!title || !actor?.accountId) throw new Error("样片名称或用户身份无效。");
    if (task?.status !== "done" || task?.accountId !== actor.accountId || task?.input?.provider !== "volcano-official") throw new Error("只能将自己的已完成火山视频保存为样片。");
    if (!Array.isArray(assetIds) || assetIds.length > 50 || new Set(assetIds).size !== assetIds.length || assetIds.some((id) => typeof id !== "string" || !/^[a-f0-9]{32}$/.test(id))) throw new Error("样片素材列表无效。");
    if (!Array.isArray(references) || references.length > 50 || references.some((item) => !item || !["image", "video", "audio"].includes(item.type) || (item.role !== undefined && (item.type !== "image" || item.role !== "first_frame")) || (item.assetId && (!assetIds.includes(item.assetId) || !/^[a-f0-9]{32}$/.test(item.assetId))) || (!item.assetId && !(typeof item.url === "string" && item.url.startsWith("https://"))))) throw new Error("样片参考素材无效。");
    if (typeof shared !== "boolean") throw new Error("样片共享设置无效。");
    const { model, prompt, ratio, resolution, duration, generateAudio } = task.input;
    const now = new Date().toISOString();
    const item = { id: randomBytes(16).toString("hex"), name: title, accountId: actor.accountId, owner: actor.username, shared, sourceTaskId: task.id, settings: { model, prompt, ratio, resolution, duration, generateAudio }, referenceMode: task.input.firstFrameImage ? "first-frame" : "reference", assetIds: [...assetIds], references: references.map((reference) => ({ type: reference.type, ...(reference.role ? { role: reference.role } : {}), ...(reference.assetId ? { assetId: reference.assetId } : {}), ...(reference.url ? { url: reference.url } : {}), ...(reference.fileName ? { fileName: String(reference.fileName).slice(0, 160) } : {}) })), createdAt: now, updatedAt: now };
    this.items.push(item);
    try { this.persist(); } catch (error) { this.items.pop(); throw error; }
    return copy(item);
  }

  list(actor) { return this.items.filter((item) => visible(item, actor)).map(copy); }
  get(id, actor) { const item = this.items.find((entry) => entry.id === id); return item && visible(item, actor) ? copy(item) : null; }

  update(id, changes, actor) {
    const index = this.items.findIndex((item) => item.id === id);
    const previous = this.items[index];
    if (!previous || !manageable(previous, actor)) throw new Error("样片不存在或无权修改。");
    const name = changes.name === undefined ? previous.name : String(changes.name).trim().slice(0, 120);
    if (!name || (changes.shared !== undefined && typeof changes.shared !== "boolean")) throw new Error("样片设置无效。");
    this.items[index] = { ...previous, name, shared: changes.shared ?? previous.shared, updatedAt: new Date().toISOString() };
    try { this.persist(); } catch (error) { this.items[index] = previous; throw error; }
    return copy(this.items[index]);
  }

  remove(id, actor) {
    const index = this.items.findIndex((item) => item.id === id);
    const item = this.items[index];
    if (!item || !manageable(item, actor)) throw new Error("样片不存在或无权删除。");
    this.items.splice(index, 1);
    try { this.persist(); } catch (error) { this.items.splice(index, 0, item); throw error; }
    return copy(item);
  }
}
