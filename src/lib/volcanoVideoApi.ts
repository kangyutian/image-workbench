export type VolcanoVideoModelId = "doubao-seedance-2.0" | "doubao-seedance-2.0-fast" | "doubao-seedance-2.0-mini" | "doubao-seedance-2.5" | "doubao-seedance-2.5-flash";
export type VolcanoVideoStatus = "queued" | "running" | "done" | "error" | "cancelled";

export interface VolcanoVideoImageUpload {
  fileName: string;
  mimeType: string;
  size: number;
  dataUrl: string;
}

export interface VolcanoVideoStagedImage {
  id?: string;
  fileName: string;
  mimeType: string;
  size: number;
  stagedUploadId: string;
}

export interface VolcanoVideoInput {
  model: VolcanoVideoModelId;
  modelId?: VolcanoVideoModelId;
  prompt: string;
  ratio: string;
  resolution: string;
  duration: number;
  generateAudio: boolean;
  firstFrameImage?: VolcanoVideoStagedImage;
  referenceImages?: VolcanoVideoStagedImage[];
  references?: Array<{ type: "image" | "video" | "audio"; role?: "first_frame"; assetId?: string; url?: string; fileName?: string }>;
}

export interface VolcanoVideoTask {
  id: string;
  kind: "video";
  status: VolcanoVideoStatus;
  createdAt: string;
  updatedAt?: string;
  input: VolcanoVideoInput;
  results: Array<{ url: string }>;
  error: string;
  providerStatus?: string;
  estimatedMicroCny?: number;
  excludedFromBilling?: boolean;
  providerUsage?: { completion_tokens?: number; total_tokens?: number; tool_usage?: { web_search?: number } };
  warning?: string;
  submissionUncertain?: boolean;
  reviewClosedAt?: string;
  missingReferences?: boolean;
  resumeAvailable?: boolean;
  retryable?: boolean;
}

export interface VolcanoVideoCapabilities {
  configured: boolean;
  teamGallery?: boolean;
  provider?: "cme" | "ark";
  estimatePricing?: { payBps: number; rates: Record<string, Record<string, [number, number]>> };
  configurationMessage?: string;
  models: Array<{ id: VolcanoVideoModelId; label: string; minDuration: number; maxDuration: number; maxImages: number; maxVideos: number; maxAudios: number; maxReferenceVideoDuration?: number; maxTotalReferenceVideoDuration?: number; resolutions: string[] }>;
  unavailableModels?: string[];
  ratios: string[];
  resolutions: string[];
}

export interface VideoTemplate {
  id: string; name: string; owner: string; shared: boolean; canEdit: boolean;
  settings: Pick<VolcanoVideoInput, "model" | "prompt" | "ratio" | "resolution" | "duration" | "generateAudio">;
  referenceMode: "first-frame" | "reference";
  references: Array<{ type: "image" | "video" | "audio"; role?: "first_frame"; assetId?: string; url?: string; fileName?: string }>;
  assets: import("./assetApi").LibraryAsset[];
  missingAssetCount: number;
}

export class VolcanoVideoRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function scopeHeaders(account?: string): Record<string,string> {
  return account ? { "X-Workbench-Account": account } : {};
}

import { accountFetch } from "./accountFetch";

async function request(path: string, init?: RequestInit) {
  const response = await accountFetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new VolcanoVideoRequestError(response.status, body?.message || `请求失败（HTTP ${response.status}）。`);
  return body;
}

export async function loadVolcanoVideoCapabilities(): Promise<VolcanoVideoCapabilities> {
  return (await request("/workbench/volcano-video/capabilities")).capabilities;
}

export async function loadVolcanoVideoTasks(account: string): Promise<VolcanoVideoTask[]> {
  const body = await request("/workbench/volcano-video/tasks", {headers:scopeHeaders(account)});
  return Array.isArray(body.tasks) ? body.tasks : [];
}

export type TeamVideo = { id: string; username: string; createdAt: string };

export async function loadTeamVideos(account: string, signal: AbortSignal): Promise<TeamVideo[]> {
  const body = await request("/workbench/volcano-video/gallery", { headers: scopeHeaders(account), signal });
  if (!Array.isArray(body.videos)) throw new Error("暂时无法加载团队成片。");
  return body.videos;
}

export function teamVideoUrl(id: string, resource: "media" | "poster") {
  return "/workbench/volcano-video/gallery/" + encodeURIComponent(id) + "/" + resource;
}

export async function listVideoTemplates(): Promise<VideoTemplate[]> {
  return (await request("/workbench/volcano-video/templates")).templates;
}

export async function saveVideoTemplate(taskId: string, name: string): Promise<VideoTemplate> {
  return (await request("/workbench/volcano-video/templates", { method: "POST", body: JSON.stringify({ taskId, name }) })).template;
}

export async function updateVideoTemplate(id: string, changes: { shared: boolean }): Promise<VideoTemplate> {
  return (await request(`/workbench/volcano-video/templates/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(changes) })).template;
}

export async function deleteVideoTemplate(id: string): Promise<void> {
  await request(`/workbench/volcano-video/templates/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function stageVolcanoVideoImage(media: VolcanoVideoImageUpload, account?: string): Promise<VolcanoVideoStagedImage> {
  const body = await request("/workbench/stage-image", {
    method: "POST",
    headers: scopeHeaders(account), signal: AbortSignal.timeout(120_000),
    body: JSON.stringify({ media, module: "official-video" }),
  });
  if (!body?.media?.stagedUploadId) throw new Error("图片暂存未返回上传凭证，请重新上传。");
  return body.media as VolcanoVideoStagedImage;
}

function submittedTask(body: { task?: VolcanoVideoTask }): VolcanoVideoTask {
  const task = body?.task;
  if (!task?.id || !task.input || !Array.isArray(task.results) || !Number.isFinite(Date.parse(task.createdAt))) {
    throw new Error("服务器未返回完整的视频任务。");
  }
  return task;
}

export async function createVolcanoVideoTask(input: VolcanoVideoInput, idempotencyKey: string, account?: string): Promise<VolcanoVideoTask> {
  return submittedTask(await request("/workbench/volcano-video/tasks", {
    method: "POST",
    headers: scopeHeaders(account), signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ ...input, idempotencyKey }),
  }));
}

export async function lookupVolcanoVideoSubmission(idempotencyKey: string, account?: string, digest?: string): Promise<VolcanoVideoTask | null> {
  try {
    return submittedTask(await request(`/workbench/volcano-video/submissions/${encodeURIComponent(idempotencyKey)}`, {
      headers: { ...scopeHeaders(account), ...(digest ? { "X-Workbench-Content": digest } : {}) },
      cache: "no-store", signal: AbortSignal.timeout(15_000),
    }));
  } catch (cause) {
    if (cause instanceof VolcanoVideoRequestError && cause.status === 404) return null;
    throw cause;
  }
}

export async function reconcileVolcanoVideoTask(id: string): Promise<{ task: VolcanoVideoTask; message: string }> {
  const body = await request(`/workbench/volcano-video/tasks/${encodeURIComponent(id)}/reconcile`, {
    method: "POST", signal: AbortSignal.timeout(45_000),
  });
  return { task: submittedTask(body), message: body.message || "已核对上游状态。" };
}

export async function retryVolcanoVideoTask(id: string, account?: string): Promise<VolcanoVideoTask> {
  return (await request(`/workbench/volcano-video/tasks/${encodeURIComponent(id)}/retry`, { method: "POST", headers: scopeHeaders(account) })).task;
}

export async function cancelVolcanoVideoTask(id: string): Promise<VolcanoVideoTask> {
  return (await request(`/workbench/volcano-video/tasks/${encodeURIComponent(id)}/cancel`, { method: "POST" })).task;
}
