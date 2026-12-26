import { prepareProductSuiteImage } from "./productSuiteImageCompression";
import { accountFetchJson, captureAccountGuard } from "./accountFetch";
import type { CreateVideoRemixInput, VideoRemixProject, VideoRemixShot } from "../videoRemixTypes";

async function request(path: string, init?: RequestInit) {
  const { response, body } = await accountFetchJson(path, init);
  if (!response.ok) throw new Error(body?.message || `请求失败（${response.status}）。`);
  return body;
}

export async function createVideoRemix(input: CreateVideoRemixInput) {
  return (await request("/workbench/video-remixes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })).project as VideoRemixProject;
}

export async function loadVideoRemixes() {
  return ((await request("/workbench/video-remixes")).projects || []) as VideoRemixProject[];
}

export async function getVideoRemix(id: string) {
  return (await request(`/workbench/video-remixes/${encodeURIComponent(id)}`)).project as VideoRemixProject;
}

export async function uploadVideoRemixSource(id: string, file: File) {
  return (await request(`/workbench/video-remixes/${encodeURIComponent(id)}/source-video`, {
    method: "POST",
    headers: { "Content-Type": file.type, "X-File-Name": encodeURIComponent(file.name) },
    body: file,
  })).project as VideoRemixProject;
}

export async function analyzeVideoRemix(id: string) {
  return (await request(`/workbench/video-remixes/${encodeURIComponent(id)}/analyze`, { method: "POST" })).project as VideoRemixProject;
}

export async function uploadVideoRemixProductImage(id: string, file: File) {
  const check = captureAccountGuard();
  const media = await prepareProductSuiteImage(file);
  check();
  const { project } = await request(`/workbench/video-remixes/${encodeURIComponent(id)}/product-images`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ media }) });
  if (project?.id !== id || !Array.isArray(project.productImages)) throw new Error("无法确认产品图上传结果，请刷新项目。");
  return project.productImages as VideoRemixProject["productImages"];
}

// The server owns task IDs, frames, approvals and results, even while a prompt is being edited.
export function editableShot({ id, order, startSeconds, endSeconds, sceneSummary, imagePrompt, videoPrompt }: VideoRemixShot) {
  return { id, order, startSeconds, endSeconds, sceneSummary, imagePrompt, videoPrompt };
}

export async function saveVideoRemixScript(id: string, input: Pick<VideoRemixProject, "title" | "overallScript"> & { shots: VideoRemixShot[]; resetGenerated?: boolean }) {
  const body = JSON.stringify({ ...input, shots: input.shots.map(editableShot) });
  const { project } = await request(`/workbench/video-remixes/${encodeURIComponent(id)}/script`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body });
  if (project?.id !== id || !project.overallScript?.trim() || !Array.isArray(project.shots) || !project.shots.length) {
    throw new Error("未收到完整的脚本保存结果，请检查后重试。");
  }
  return project as VideoRemixProject;
}

export async function confirmVideoRemixScript(id: string) {
  return (await request(`/workbench/video-remixes/${encodeURIComponent(id)}/confirm-script`, { method: "POST" })).project as VideoRemixProject;
}

export async function generateVideoRemixStoryboards(id: string) {
  return (await request(`/workbench/video-remixes/${encodeURIComponent(id)}/storyboards`, { method: "POST" })).project as VideoRemixProject;
}

export async function retryVideoRemixImage(id: string, shotId: string) {
  return (await request(`/workbench/video-remixes/${encodeURIComponent(id)}/shots/${encodeURIComponent(shotId)}/retry-image`, { method: "POST" })).project as VideoRemixProject;
}

export async function approveVideoRemixImage(id: string, shotId: string) {
  return (await request(`/workbench/video-remixes/${encodeURIComponent(id)}/shots/${encodeURIComponent(shotId)}/approve-image`, { method: "POST" })).project as VideoRemixProject;
}

export async function generateVideoRemixVideos(id: string) {
  return (await request(`/workbench/video-remixes/${encodeURIComponent(id)}/videos`, { method: "POST" })).project as VideoRemixProject;
}

export async function retryVideoRemixVideo(id: string, shotId: string) {
  return (await request(`/workbench/video-remixes/${encodeURIComponent(id)}/shots/${encodeURIComponent(shotId)}/retry-video`, { method: "POST" })).project as VideoRemixProject;
}

export async function deleteVideoRemix(id: string) {
  await request(`/workbench/video-remixes/${encodeURIComponent(id)}`, { method: "DELETE" });
}
