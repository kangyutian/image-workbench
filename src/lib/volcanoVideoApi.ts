export type VolcanoVideoModelId = "doubao-seedance-2.0" | "doubao-seedance-2.0-fast" | "doubao-seedance-2.0-mini" | "doubao-seedance-2.5" | "doubao-seedance-2.5-flash";
export type VolcanoVideoStatus = "queued" | "running" | "done" | "error" | "cancelled";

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
  resultExpired?: boolean;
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

import { accountFetch, accountFetchJson } from "./accountFetch";

export async function requestVideoLink(id:string, account:string, signal:AbortSignal) {
  const {response,body} = await accountFetchJson("/workbench/volcano-video/tasks/" + encodeURIComponent(id) + "/download-link", {
    method:"POST", headers:scopeHeaders(account), signal, redirect:"error", mode:"same-origin",
  });
  if (!response.ok) throw new Error("视频链接暂不可用");
  const url = new URL(body.url, location.origin);
  const local = body.source === "workbench" && url.origin === location.origin &&
    url.pathname === "/workbench/volcano-video/downloads/" + encodeURIComponent(id) && url.searchParams.has("ticket");
  const direct = body.source === "provider" && url.origin === "https://ark-acg-cn-beijing.tos-cn-beijing.volces.com";
  if (!(local || direct) || url.username || url.password || !Number.isFinite(body.expiresAt) || body.expiresAt <= Date.now()) {
    throw new Error("链接无效或已过期");
  }
  return {url:url.href, direct, expiresAt:body.expiresAt as number};
}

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
  // A pending read blocks the next poll. Bound the entire read, including JSON decoding.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const body = await request("/workbench/volcano-video/tasks", {
      headers: scopeHeaders(account), signal: controller.signal,
    });
    // Older canvas entries can lack a creation date, unlike a new submission receipt.
    if (!Array.isArray(body?.tasks) || !body.tasks.every(hasTaskData)) {
      throw new Error("未收到完整的任务列表。");
    }
    return body.tasks;
  } catch (cause) {
    if (controller.signal.aborted) throw new Error("任务列表加载超时。");
    throw cause;
  } finally {
    clearTimeout(timer);
  }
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

function hasTaskData(task?: VolcanoVideoTask): task is VolcanoVideoTask {
  return !!task?.id && !!task.input && Array.isArray(task.results);
}

function submittedTask(body: { task?: VolcanoVideoTask }): VolcanoVideoTask {
  const task = body?.task;
  if (!hasTaskData(task) || !Number.isFinite(Date.parse(task.createdAt))) {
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
  return submittedTask(await request(`/workbench/volcano-video/tasks/${encodeURIComponent(id)}/retry`, {
    method: "POST", headers: scopeHeaders(account), signal: AbortSignal.timeout(30_000),
  }));
}

export async function cancelVolcanoVideoTask(id: string): Promise<VolcanoVideoTask> {
  return submittedTask(await request(`/workbench/volcano-video/tasks/${encodeURIComponent(id)}/cancel`, {
    method: "POST", signal: AbortSignal.timeout(30_000),
  }));
}
