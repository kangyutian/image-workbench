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
  providerUsage?: { completion_tokens?: number; total_tokens?: number; tool_usage?: { web_search?: number } };
  warning?: string;
  submissionUncertain?: boolean;
  resumeAvailable?: boolean;
  retryable?: boolean;
}

export interface VolcanoVideoCapabilities {
  configured: boolean;
  configurationMessage?: string;
  models: Array<{ id: VolcanoVideoModelId; label: string; minDuration: number; maxDuration: number; maxImages: number; maxVideos: number; maxAudios: number; maxReferenceVideoDuration?: number; maxTotalReferenceVideoDuration?: number; resolutions: string[] }>;
  unavailableModels?: string[];
  ratios: string[];
  resolutions: string[];
}

export interface VolcanoVideoKeyAssignments {
  slots: Array<{ id: string; status: "ready" | "missing" | "duplicate"; accountId: string | null }>;
  accounts: Array<{ accountId: string; username: string }>;
}

export interface VideoTemplate {
  id: string; name: string; owner: string; shared: boolean; canEdit: boolean;
  settings: Pick<VolcanoVideoInput, "model" | "prompt" | "ratio" | "resolution" | "duration" | "generateAudio">;
  referenceMode: "first-frame" | "reference";
  references: Array<{ type: "image" | "video" | "audio"; role?: "first_frame"; assetId?: string; url?: string; fileName?: string }>;
  assets: import("./assetApi").LibraryAsset[];
  missingAssetCount: number;
}

async function request(path: string, init?: RequestInit) {
  const response = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.message || "请求失败，请稍后重试。");
  return body;
}

export async function loadVolcanoVideoCapabilities(): Promise<VolcanoVideoCapabilities> {
  return (await request("/workbench/volcano-video/capabilities")).capabilities;
}

export async function loadVolcanoVideoKeys(): Promise<VolcanoVideoKeyAssignments> {
  return request("/admin/volcano-video/keys");
}

export async function saveVolcanoVideoKey(id: string, accountId: string | null): Promise<VolcanoVideoKeyAssignments> {
  return request("/admin/volcano-video/keys", { method: "PATCH", body: JSON.stringify({ id, accountId }) });
}

export async function loadVolcanoVideoTasks(): Promise<VolcanoVideoTask[]> {
  const body = await request("/workbench/volcano-video/tasks");
  return Array.isArray(body.tasks) ? body.tasks : [];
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

export async function stageVolcanoVideoImage(media: VolcanoVideoImageUpload): Promise<VolcanoVideoStagedImage> {
  const body = await request("/workbench/stage-image", {
    method: "POST",
    body: JSON.stringify({ media, module: "official-video" }),
  });
  if (!body?.media?.stagedUploadId) throw new Error("首帧图片暂存成功，但没有返回上传凭证。");
  return body.media as VolcanoVideoStagedImage;
}

export async function createVolcanoVideoTask(input: VolcanoVideoInput): Promise<VolcanoVideoTask> {
  return (await request("/workbench/volcano-video/tasks", {
    method: "POST",
    body: JSON.stringify({ ...input, idempotencyKey: crypto.randomUUID() }),
  })).task;
}

export async function retryVolcanoVideoTask(id: string): Promise<VolcanoVideoTask> {
  return (await request(`/workbench/volcano-video/tasks/${encodeURIComponent(id)}/retry`, { method: "POST" })).task;
}

export async function cancelVolcanoVideoTask(id: string): Promise<VolcanoVideoTask> {
  return (await request(`/workbench/volcano-video/tasks/${encodeURIComponent(id)}/cancel`, { method: "POST" })).task;
}
