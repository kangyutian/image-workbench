export interface LibraryAsset {
  id: string; name: string; kind: "image" | "video"; mimeType: string; size: number;
  width?: number; height?: number; durationSeconds?: number;
  shared: boolean; owner: string; createdAt: string; updatedAt: string; canEdit: boolean; url: string;
}

import { accountFetch } from "./accountFetch";

async function request(path: string, init?: RequestInit) {
  const response = await accountFetch(path, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || "素材请求失败，请重试。");
  return data;
}

export async function listAssets(): Promise<LibraryAsset[]> {
  return (await request("/workbench/assets")).assets;
}

export async function listVideoReferences(): Promise<LibraryAsset[]> {
  return (await request("/workbench/volcano-video/references")).assets;
}

export async function uploadAsset(file: File): Promise<LibraryAsset> {
  return (await request(`/workbench/assets?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "Content-Type": file.type }, body: file })).asset;
}

export async function uploadVideoReference(file: File): Promise<LibraryAsset> {
  return (await request(`/workbench/volcano-video/references?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "Content-Type": file.type }, body: file })).asset;
}

export async function updateAsset(id: string, changes: { name?: string; shared?: boolean }): Promise<LibraryAsset> {
  return (await request(`/workbench/assets/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(changes) })).asset;
}

export async function deleteAsset(id: string): Promise<void> {
  await request(`/workbench/assets/${encodeURIComponent(id)}`, { method: "DELETE" });
}
