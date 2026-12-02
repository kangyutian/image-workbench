import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const clone = (value) => JSON.parse(JSON.stringify(value));
const NODE_TYPES = new Set(["asset", "task", "result"]);
const ASPECT_RATIOS = new Set(["9:16", "16:9", "1:1"]);

export function validateCanvasClips(clips) {
  if (!Array.isArray(clips) || clips.length > 20) throw new Error("时间线最多放入 20 个视频片段。");
  const seen = new Set();
  let totalSeconds = 0;
  const normalized = clips.map((clip) => {
    if (!clip || typeof clip.taskId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(clip.taskId) || seen.has(clip.taskId)) throw new Error("时间线片段无效或重复。");
    const startSeconds = Number(clip.startSeconds);
    const endSeconds = Number(clip.endSeconds);
    const duration = endSeconds - startSeconds;
    if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds <= startSeconds || endSeconds > 3600 || duration > 180) throw new Error("片段入点和出点无效。");
    seen.add(clip.taskId);
    totalSeconds += duration;
    return { taskId: clip.taskId, startSeconds: Math.round(startSeconds * 1000) / 1000, endSeconds: Math.round(endSeconds * 1000) / 1000 };
  });
  if (totalSeconds > 300) throw new Error("成片总时长不能超过 5 分钟，请缩短片段。");
  return normalized;
}

export function validateCanvasGraph(graph) {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges) || graph.nodes.length > 100 || graph.edges.length > 300) throw new Error("画布节点或连线数量无效。");
  const ids = new Set();
  const nodes = graph.nodes.map((node) => {
    if (!node || typeof node.id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(node.id) || ids.has(node.id) || !NODE_TYPES.has(node.type)) throw new Error("画布节点无效。");
    if (!Number.isFinite(node.x) || !Number.isFinite(node.y) || Math.abs(node.x) > 100000 || Math.abs(node.y) > 100000) throw new Error("画布节点位置无效。");
    if (typeof node.refId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(node.refId)) throw new Error("画布节点引用无效。");
    ids.add(node.id);
    return { id: node.id, type: node.type, refId: node.refId, x: node.x, y: node.y };
  });
  const seen = new Set();
  const edges = graph.edges.map((edge) => {
    if (!edge || !ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) throw new Error("画布连线无效。");
    const key = `${edge.from}:${edge.to}`;
    if (seen.has(key)) throw new Error("画布连线重复。");
    seen.add(key);
    return { from: edge.from, to: edge.to };
  });
  return { nodes, edges };
}

export class VideoCanvasStore {
  constructor({ file }) {
    this.file = file;
    if (!existsSync(file)) this.items = [];
    else {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (!Array.isArray(parsed.canvases)) throw new Error("画布数据无效。");
      this.items = parsed.canvases;
    }
  }
  persist() {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(temporary, JSON.stringify({ version: 1, canvases: this.items }, null, 2), { mode: 0o600 });
    renameSync(temporary, this.file);
  }
  list(actor) { return this.items.filter((item) => item.accountId === actor?.accountId).map(clone); }
  get(id, actor) { const item = this.items.find((entry) => entry.id === id && entry.accountId === actor?.accountId); return item ? clone(item) : null; }
  create(name, actor) {
    const title = String(name || "").trim().slice(0, 120);
    if (!title || !actor?.accountId) throw new Error("画布名称或用户身份无效。");
    const now = new Date().toISOString();
    const item = { id: randomBytes(16).toString("hex"), accountId: actor.accountId, owner: actor.username, name: title, aspectRatio: "9:16", clips: [], graph: { nodes: [], edges: [] }, createdAt: now, updatedAt: now };
    this.items.push(item);
    try { this.persist(); } catch (error) { this.items.pop(); throw error; }
    return clone(item);
  }
  update(id, actor, input) {
    const index = this.items.findIndex((item) => item.id === id && item.accountId === actor?.accountId);
    if (index < 0) throw new Error("画布不存在或无权修改。");
    const previous = this.items[index];
    const name = input.name === undefined ? previous.name : String(input.name).trim().slice(0, 120);
    if (!name) throw new Error("请填写画布名称。");
    const graph = input.graph === undefined ? previous.graph : validateCanvasGraph(input.graph);
    const clips = input.clips === undefined ? previous.clips || [] : validateCanvasClips(input.clips);
    const aspectRatio = input.aspectRatio === undefined ? previous.aspectRatio || "9:16" : String(input.aspectRatio);
    if (!ASPECT_RATIOS.has(aspectRatio)) throw new Error("画布比例无效。");
    this.items[index] = { ...previous, name, graph, clips, aspectRatio, updatedAt: new Date().toISOString() };
    try { this.persist(); } catch (error) { this.items[index] = previous; throw error; }
    return clone(this.items[index]);
  }
  remove(id, actor) {
    const index = this.items.findIndex((item) => item.id === id && item.accountId === actor?.accountId);
    if (index < 0) throw new Error("画布不存在或无权删除。");
    const [item] = this.items.splice(index, 1);
    try { this.persist(); } catch (error) { this.items.splice(index, 0, item); throw error; }
    return clone(item);
  }
}
