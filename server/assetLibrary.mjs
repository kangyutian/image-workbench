import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";

const execFileAsync = promisify(execFile);

const MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/webm", "video/quicktime"]);
const clone = (value) => JSON.parse(JSON.stringify(value));

export function validateAssetMetadata(input = {}) {
  const mimeType = String(input.mimeType || "").toLowerCase();
  const size = Number(input.size);
  if (!MIME_TYPES.has(mimeType)) throw new Error("不支持的素材格式。");
  if (!Number.isSafeInteger(size) || size <= 0 || size > (mimeType.startsWith("image/") ? 30 : 200) * 1024 * 1024) throw new Error("素材文件大小无效。");
  const name = String(input.name || "").trim().slice(0, 120);
  if (!name) throw new Error("请填写素材名称。");
  const metadata = { name, mimeType, size, kind: mimeType.startsWith("image/") ? "image" : "video" };
  for (const key of ["width", "height"]) {
    if (input[key] === undefined) continue;
    const dimension = Number(input[key]);
    if (!Number.isSafeInteger(dimension) || dimension <= 0 || dimension > 100_000) throw new Error("素材尺寸无效。");
    metadata[key] = dimension;
  }
  if (input.durationSeconds !== undefined) {
    const durationSeconds = Number(input.durationSeconds);
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 86_400) throw new Error("视频时长无效。");
    metadata.durationSeconds = durationSeconds;
  }
  return metadata;
}

export async function inspectAssetFile(filePath, mimeType, { ffprobePath } = {}) {
  const declaredMime = String(mimeType || "").toLowerCase();
  if (declaredMime.startsWith("image/")) {
    let image;
    try {
      image = await sharp(filePath, { limitInputPixels: 40_000_000, failOn: "error" }).metadata();
      // Decode the pixels too; metadata alone accepts truncated files with intact headers.
      await sharp(filePath, { limitInputPixels: 40_000_000, failOn: "error" }).stats();
    } catch {
      throw new Error("上传内容不是完整、有效的图片文件。");
    }
    const actualMime = ({ jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" })[image.format];
    if (!actualMime || actualMime !== declaredMime) throw new Error("图片实际格式与上传类型不一致。");
    return { width: image.width, height: image.height };
  }

  if (!ffprobePath) throw new Error("服务器未配置 ffprobe，无法验证视频文件。");
  let details;
  try {
    const { stdout } = await execFileAsync(ffprobePath, [
      "-v", "error",
      "-show_entries", "format=format_name,duration:stream=codec_type,width,height",
      "-of", "json",
      filePath,
    ], { timeout: 20_000, maxBuffer: 1024 * 1024 });
    details = JSON.parse(stdout);
  } catch {
    throw new Error("上传内容不是可读取的完整视频文件。");
  }
  const formats = String(details.format?.format_name || "").toLowerCase().split(",");
  const isWebm = declaredMime === "video/webm" && formats.some((format) => ["webm", "matroska"].includes(format));
  const isMp4 = declaredMime === "video/mp4" && formats.includes("mp4");
  const isQuickTime = declaredMime === "video/quicktime" && formats.includes("mov");
  const videoStream = Array.isArray(details.streams) ? details.streams.find((stream) => stream.codec_type === "video") : null;
  const durationSeconds = Number(details.format?.duration);
  if (!(isWebm || isMp4 || isQuickTime) || !videoStream || !Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    throw new Error("视频实际格式与上传类型不一致，或文件不含有效视频轨道。");
  }
  const width = Number(videoStream.width);
  const height = Number(videoStream.height);
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0) throw new Error("视频尺寸无效。");
  return { width, height, durationSeconds };
}

export function canViewAsset(asset, actor) {
  return Boolean(asset && actor?.accountId && (actor.role === "admin" || asset.accountId === actor.accountId || asset.shared === true));
}

export function canManageAsset(asset, actor) {
  return Boolean(asset && actor?.accountId && (actor.role === "admin" || asset.accountId === actor.accountId));
}

export class AssetLibrary {
  constructor({ file }) {
    if (!file) throw new Error("Asset library file is required.");
    this.file = file;
    if (!existsSync(file)) this.assets = [];
    else {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (!Array.isArray(parsed.assets)) throw new Error("Asset library data is invalid.");
      this.assets = parsed.assets;
    }
  }

  persist() {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomBytes(6).toString("hex")}.tmp`;
    writeFileSync(temporary, JSON.stringify({ version: 1, assets: this.assets }, null, 2), { mode: 0o600 });
    renameSync(temporary, this.file);
  }

  create(input, actor) {
    if (!actor?.accountId) throw new Error("需要有效的用户身份。");
    const metadata = validateAssetMetadata(input);
    const id = randomBytes(16).toString("hex");
    const now = new Date().toISOString();
    const asset = { id, ...metadata, accountId: actor.accountId, owner: String(actor.username || ""), shared: input.shared === true, ...(input.videoReference === true ? { videoReference: true } : {}), createdAt: now, updatedAt: now };
    this.assets.push(asset);
    try { this.persist(); } catch (error) { this.assets.pop(); throw error; }
    return clone(asset);
  }

  list(actor) { return this.assets.filter((asset) => canViewAsset(asset, actor)).map(clone); }
  get(id, actor) { const asset = this.assets.find((item) => item.id === id); return canViewAsset(asset, actor) ? clone(asset) : null; }

  update(id, actor, changes = {}) {
    const index = this.assets.findIndex((asset) => asset.id === id);
    const original = this.assets[index];
    if (!canManageAsset(original, actor)) throw new Error("素材不存在或无权修改。");
    if (changes.shared !== undefined && typeof changes.shared !== "boolean") throw new Error("共享设置无效。");
    const name = changes.name === undefined ? original.name : String(changes.name).trim().slice(0, 120);
    if (!name) throw new Error("请填写素材名称。");
    this.assets[index] = { ...original, name, shared: changes.shared === undefined ? original.shared : changes.shared, updatedAt: new Date().toISOString() };
    try { this.persist(); } catch (error) { this.assets[index] = original; throw error; }
    return clone(this.assets[index]);
  }

  remove(id, actor) {
    const index = this.assets.findIndex((asset) => asset.id === id);
    const original = this.assets[index];
    if (!canManageAsset(original, actor)) throw new Error("素材不存在或无权删除。");
    this.assets.splice(index, 1);
    try { this.persist(); } catch (error) { this.assets.splice(index, 0, original); throw error; }
    return clone(original);
  }
}
