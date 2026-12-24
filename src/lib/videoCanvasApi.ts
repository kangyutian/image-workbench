export type CanvasNode = { id: string; type: "asset" | "task" | "result"; refId: string; x: number; y: number };
export type CanvasGraph = { nodes: CanvasNode[]; edges: Array<{ from: string; to: string }> };
export type TimelineClip = { taskId: string; startSeconds: number; endSeconds: number };
export type Canvas = {
  id: string;
  accountId?: string;
  name: string;
  graph: CanvasGraph;
  clips: TimelineClip[];
  aspectRatio: "9:16" | "16:9" | "1:1";
  updatedAt: string;
};
export type CanvasExport = {
  id: string;
  canvasId: string;
  status: "queued" | "running" | "done" | "error";
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
  url?: string;
  error?: string;
};

import { accountFetch } from "./accountFetch";

const base = "/workbench/volcano-video/canvases";

async function request(path: string, init?: RequestInit) {
  const response = await accountFetch(base + path, { ...init, headers: { "Content-Type": "application/json" } });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.message || "画布请求失败。");
  return body;
}

export async function loadCanvases(): Promise<Canvas[]> {
  const { canvases } = await request("");
  if (!Array.isArray(canvases)) throw new Error("无法读取画布列表。");
  return canvases;
}

export async function createCanvas(name: string): Promise<Canvas> {
  const { canvas } = await request("", { method: "POST", body: JSON.stringify({ name }) });
  if (!canvas?.id) throw new Error("无法确认新建的画布。");
  return canvas;
}

export async function saveCanvas({ id, graph, clips = [], aspectRatio = "9:16" }: Canvas): Promise<Canvas> {
  const { canvas } = await request(`/${encodeURIComponent(id)}`, {
    method: "PATCH", body: JSON.stringify({ graph, clips, aspectRatio }),
  });
  if (canvas?.id !== id || !canvas.graph) throw new Error("无法确认画布是否保存，请稍后重试。");
  return canvas;
}

function exportPath(id: string) {
  return `/${encodeURIComponent(id)}/exports`;
}

export async function loadCanvasExports(canvasId: string): Promise<CanvasExport[]> {
  const { exports } = await request(exportPath(canvasId));
  if (!Array.isArray(exports)) throw new Error("无法读取导出记录。");
  return exports.filter((job: CanvasExport) => job?.canvasId === canvasId && job.id &&
    (!job.expiresAt || Date.parse(job.expiresAt) > Date.now()) &&
    (job.status !== "done" || job.url));
}

export async function startCanvasExport(canvasId: string): Promise<CanvasExport> {
  const { export: job } = await request(exportPath(canvasId), { method: "POST" });
  if (!job?.id || job.canvasId !== canvasId) throw new Error("无法确认合成任务，请刷新导出记录。");
  return job;
}
