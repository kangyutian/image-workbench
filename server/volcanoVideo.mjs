export const VOLCANO_VIDEO_API_BASE_URL = "https://api.wavespeed.ai";
export const VOLCANO_VIDEO_MODELS = Object.freeze({
  "doubao-seedance-2.0": Object.freeze({ apiModelId: "bytedance/seedance-2.0", label: "Seedance 2.0", minDuration: 4, maxDuration: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, resolutions: ["480p", "720p", "1080p"] }),
  "doubao-seedance-2.0-fast": Object.freeze({ apiModelId: "bytedance/seedance-2.0-fast", label: "Seedance 2.0 Fast", minDuration: 4, maxDuration: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, resolutions: ["480p", "720p", "1080p"] }),
  "doubao-seedance-2.0-mini": Object.freeze({ apiModelId: "bytedance/seedance-2.0-mini", label: "Seedance 2.0 Mini", minDuration: 4, maxDuration: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, resolutions: ["480p", "720p", "1080p"] }),
  "doubao-seedance-2.5": Object.freeze({ apiModelId: "bytedance/seedance-2.5", label: "Seedance 2.5", minDuration: 4, maxDuration: 30, maxImages: 30, maxVideos: 10, maxAudios: 10, resolutions: ["480p", "720p", "1080p"] }),
  "doubao-seedance-2.5-flash": Object.freeze({ apiModelId: "bytedance/seedance-2.5-flash", label: "Seedance 2.5 Flash", minDuration: 4, maxDuration: 30, maxImages: 10, maxVideos: 5, maxAudios: 5, resolutions: ["480p", "720p", "1080p"] }),
});

const RATIOS = new Set(["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"]);
const RESOLUTIONS = new Set(["480p", "720p", "1080p"]);
const API_PATH = "/api/v3";

export function normalizeVolcanoVideoInput(input = {}) {
  const hasModel = Object.hasOwn(VOLCANO_VIDEO_MODELS, input.model);
  const model = input.model && !hasModel ? String(input.model) : hasModel ? input.model : "doubao-seedance-2.0";
  const defaults = {
    model,
    prompt: String(input.prompt || "").trim(),
    ratio: "adaptive",
    resolution: "720p",
    duration: 5,
    generateAudio: input.generateAudio !== false,
  };
  if (input.firstFrameImage && typeof input.firstFrameImage === "object" && !Array.isArray(input.firstFrameImage)) {
    const image = input.firstFrameImage;
    defaults.firstFrameImage = {
      ...(typeof image.stagedUploadId === "string" ? { stagedUploadId: image.stagedUploadId } : {}),
      ...(typeof image.stagedPath === "string" ? { stagedPath: image.stagedPath } : {}),
      ...(typeof image.fileName === "string" ? { fileName: image.fileName } : {}),
      ...(typeof image.mimeType === "string" ? { mimeType: image.mimeType } : {}),
      ...(Number.isFinite(Number(image.size)) && Number(image.size) > 0 ? { size: Number(image.size) } : {}),
    };
  }
  if (Array.isArray(input.referenceImages)) defaults.referenceImages = input.referenceImages.map(image => ({ stagedUploadId: String(image?.stagedUploadId || ""), stagedPath: String(image?.stagedPath || ""), fileName: String(image?.fileName || ""), mimeType: String(image?.mimeType || ""), size: Number(image?.size || 0) }));
  if (Array.isArray(input.references)) defaults.references = input.references.map((item) => ({
    type: String(item?.type || ""),
    ...(item?.role === "first_frame" ? { role: "first_frame" } : {}),
    ...(typeof item?.url === "string" ? { url: item.url.trim() } : {}),
    ...(typeof item?.assetId === "string" ? { assetId: item.assetId } : {}),
    ...(typeof item?.fileName === "string" ? { fileName: item.fileName.slice(0, 160) } : {}),
  }));
  if (RATIOS.has(input.ratio)) defaults.ratio = input.ratio;
  if (RESOLUTIONS.has(input.resolution)) defaults.resolution = input.resolution;
  if (input.duration !== undefined && input.duration !== null && input.duration !== "") defaults.duration = Number(input.duration);
  if (defaults.model.startsWith("doubao-seedance-2.5") && defaults.firstFrameImage) defaults.ratio = "adaptive";
  return defaults;
}

export function validateVolcanoVideoInput(input = {}) {
  const normalized = normalizeVolcanoVideoInput(input);
  const selectedModel = VOLCANO_VIDEO_MODELS[normalized.model];
  const model = selectedModel || VOLCANO_VIDEO_MODELS["doubao-seedance-2.0"];
  const errors = [];
  if (!selectedModel) errors.push("请选择有效的 Seedance 模型。");
  else if (!selectedModel.apiModelId) errors.push(`${selectedModel.label}目前未在 WaveSpeed 上游提供。`);
  if (!normalized.prompt) errors.push("请输入提示词，再提交视频任务。");
  if (normalized.prompt.length > 2000) errors.push("提示词不能超过 2000 个字符。");
  if (!Number.isInteger(normalized.duration) || (normalized.duration !== -1 && (normalized.duration < model.minDuration || normalized.duration > model.maxDuration))) {
    errors.push(`${model.label} 时长须为 ${model.minDuration}–${model.maxDuration} 秒，或选择智能时长。`);
  }
  if (input.references !== undefined && !Array.isArray(input.references)) errors.push("参考素材无效。");
  const references = normalized.references || [];
  if (input.firstFrameImage && references.length) errors.push("首帧模式不能同时使用其他参考素材。");
  for (const [type, limit] of [["image", model.maxImages], ["video", model.maxVideos], ["audio", model.maxAudios]]) {
    const stagedCount = type === "image" ? (normalized.referenceImages || []).length + Number(Boolean(normalized.firstFrameImage)) : 0;
    if (references.filter((item) => item.type === type).length + stagedCount > limit) errors.push(`${model.label}最多支持 ${limit} 个${type === "image" ? "图片" : type === "video" ? "视频" : "音频"}参考素材。`);
  }
  if (references.some((item) => !["image", "video", "audio"].includes(item.type))) errors.push("参考素材类型无效。");
  for (const item of references) {
    const validAssetId = typeof item.assetId === "string" && /^[a-f0-9]{32}$/.test(item.assetId);
    const validUrl = typeof item.url === "string" && item.url.length <= 4096 && (() => {
      try {
        const parsed = new URL(item.url);
        const host = parsed.hostname.toLowerCase();
        return parsed.protocol === "https:" && !parsed.username && !parsed.password
          && host !== "localhost" && !host.endsWith(".localhost") && !host.endsWith(".local")
          && !host.endsWith(".internal") && !/^(127\.|10\.|192\.168\.|169\.254\.)/.test(host);
      } catch { return false; }
    })();
    if (!validAssetId && !validUrl) errors.push("参考素材须选择已上传文件或可公开访问的 HTTPS 链接。");
    if (item.role !== undefined && (item.type !== "image" || item.role !== "first_frame")) errors.push("参考图片用途无效。");
    if (validAssetId && item.url) errors.push("参考素材只能使用已上传文件或外部链接其中一种方式。");
    if (validAssetId && item.type === "audio") errors.push("音频参考请使用可公开访问的 HTTPS 链接。");
  }
  if (references.some((item) => item.type === "audio") && normalized.model.startsWith("doubao-seedance-2.0")
    && !references.some((item) => item.type === "image" || item.type === "video")
    && !(normalized.referenceImages || []).length && !normalized.firstFrameImage) errors.push("Seedance 2.0 音频参考必须搭配图片或视频。");
  if (input.ratio !== undefined && !RATIOS.has(input.ratio)) errors.push("视频比例无效。");
  if (input.resolution !== undefined && !RESOLUTIONS.has(input.resolution)) errors.push("视频分辨率无效。");
  if (!model.resolutions.includes(normalized.resolution)) errors.push(`${model.label}仅支持 ${model.resolutions.join("、")} 分辨率。`);
  if (input.generateAudio !== undefined && typeof input.generateAudio !== "boolean") errors.push("音频设置无效。");
  if (input.firstFrameImage !== undefined && input.firstFrameImage !== null) {
    const image = input.firstFrameImage;
    if (!image || typeof image !== "object" || Array.isArray(image) || !/^[A-Za-z0-9_-]{1,100}$/.test(String(image.stagedUploadId || ""))) {
      errors.push("首帧图片上传凭证无效，请重新上传图片。");
    } else if (!String(image.mimeType || "").toLowerCase().startsWith("image/")) {
      errors.push("首帧文件必须是图片。");
    } else if (!Number.isFinite(Number(image.size)) || Number(image.size) <= 0 || Number(image.size) >= 30 * 1024 * 1024) {
      errors.push("首帧图片必须大于 0 且小于 30MB。");
    }
  }
  if (input.referenceImages !== undefined) {
    if (!Array.isArray(input.referenceImages) || input.referenceImages.length > model.maxImages) errors.push(`${model.label}最多支持 ${model.maxImages} 张参考图片。`);
    else {
      if (input.firstFrameImage && input.referenceImages.length) errors.push("首帧和参考图不能同时使用。");
      if (input.referenceImages.some(image => !image || !/^[A-Za-z0-9_-]{1,100}$/.test(String(image.stagedUploadId || "")) || !String(image.mimeType || "").startsWith("image/") || !Number.isFinite(Number(image.size)) || Number(image.size) <= 0 || Number(image.size) >= 30 * 1024 * 1024)) errors.push("参考图片无效，请重新上传。");
      if (input.referenceImages.reduce((total, image) => total + Number(image?.size || 0), 0) > 40 * 1024 * 1024) errors.push("参考图片合计不能超过 40MB。");
    }
  }
  return errors;
}

export function volcanoVideoPayloadFor(input = {}, _safetyIdentifier = "", firstFrameDataUrl = "", referenceDataUrls = [], resolvedReferences = []) {
  const normalized = normalizeVolcanoVideoInput(input);
  const errors = validateVolcanoVideoInput(input);
  if (errors.length) throw new Error(errors[0]);
  const apiModelId = VOLCANO_VIDEO_MODELS[normalized.model].apiModelId;
  if (normalized.firstFrameImage && !firstFrameDataUrl) throw new Error("首帧图片暂时不可用，请重新上传后再试。");
  if (firstFrameDataUrl && !/^data:image\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n]+$/i.test(firstFrameDataUrl)) {
    throw new Error("首帧图片数据无效，请重新上传后再试。");
  }
  if ((normalized.referenceImages || []).length !== referenceDataUrls.length || referenceDataUrls.some(url => !/^data:image\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n]+$/i.test(url))) throw new Error("参考图片数据无效，请重新上传。");
  if (firstFrameDataUrl && !/^data:image\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n]+$/i.test(firstFrameDataUrl)) throw new Error("首帧图片数据无效，请重新上传。");
  const references = normalized.references || [];
  if (references.length !== resolvedReferences.length) throw new Error("参考素材数据不完整，请重新选择素材后再试。");
  const referenceImages = [...referenceDataUrls];
  const referenceVideos = [];
  const referenceAudios = [];
  for (const [index, reference] of references.entries()) {
    const url = resolvedReferences[index];
    if (typeof url !== "string" || !/^https:\/\//i.test(url)) throw new Error("参考素材链接无效。");
    if (reference.type === "image") referenceImages.push(url);
    else if (reference.type === "video") referenceVideos.push(url);
    else if (reference.type === "audio") referenceAudios.push(url);
  }
  const payload = {
    model: apiModelId,
    prompt: normalized.prompt,
    resolution: normalized.resolution,
    duration: normalized.duration,
    generate_audio: normalized.generateAudio,
  };
  if (normalized.ratio !== "adaptive") payload.aspect_ratio = normalized.ratio;
  if (firstFrameDataUrl) payload.image = firstFrameDataUrl;
  if (referenceImages.length) payload.reference_images = referenceImages;
  if (referenceVideos.length) payload.reference_videos = referenceVideos;
  if (referenceAudios.length) payload.reference_audios = referenceAudios;
  payload.output_format = "mp4";
  return payload;
}

export function volcanoVideoStatus(status) {
  const normalized = String(status || "").toLowerCase();
  if (["queued", "pending", "created"].includes(normalized)) return "queued";
  if (["running", "processing", "in_progress", "in-progress"].includes(normalized)) return "running";
  if (["succeeded", "success", "completed"].includes(normalized)) return "done";
  if (["failed", "error", "expired", "timeout", "deleted"].includes(normalized)) return "error";
  if (["cancelled", "canceled"].includes(normalized)) return "cancelled";
  return "running";
}

export function createVolcanoVideoClient({
  apiKey,
  baseUrl = VOLCANO_VIDEO_API_BASE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30_000,
} = {}) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("WaveSpeed Seedance API Key 未配置。");
  const endpoint = new URL(baseUrl);
  if (endpoint.protocol !== "https:") throw new Error("WaveSpeed API 地址必须使用 HTTPS。");
  if (endpoint.pathname !== "/" || endpoint.search || endpoint.hash) throw new Error("WaveSpeed API 地址只能包含主机名。");
  if (typeof fetchImpl !== "function") throw new Error("当前运行环境不支持 HTTP 请求。");
  const base = endpoint.toString().replace(/\/$/, "");

  async function request(url, { method = "GET", body } = {}) {
    const response = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || (payload?.code !== undefined && payload.code !== 200)) {
      const message = payload?.error?.message || payload?.message || (typeof payload?.error === "string" ? payload.error : "");
      const error = new Error(message || `WaveSpeed Seedance 请求失败（HTTP ${response.status}）。`);
      error.statusCode = response.status;
      error.providerCode = payload?.error_code || payload?.error?.code || payload?.code || null;
      throw error;
    }
    return payload?.data ?? payload;
  }

  async function uploadDataUrl(value) {
    if (typeof value !== "string" || !value.startsWith("data:")) return value;
    const match = value.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=\r\n]+)$/i);
    if (!match) throw new Error("参考素材图片数据无效。");
    const mimeType = match[1].toLowerCase();
    const bytes = Buffer.from(match[2].replace(/\s/g, ""), "base64");
    const extension = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" })[mimeType] || "bin";
    const ticket = await request(`${base}${API_PATH}/media/uploads`, {
      method: "POST",
      body: { filename: `reference.${extension}`, size: bytes.length, content_type: mimeType },
    });
    const upload = ticket?.upload;
    if (!ticket?.download_url || !upload?.url || typeof upload.headers !== "object") throw new Error("WaveSpeed 未返回有效的素材上传地址。");
    const response = await fetchImpl(upload.url, {
      method: upload.method || "PUT",
      headers: upload.headers,
      body: bytes,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const error = new Error(`WaveSpeed 参考素材上传失败（HTTP ${response.status}）。`);
      error.statusCode = response.status;
      throw error;
    }
    return ticket.download_url;
  }

  async function createTask(payload = {}) {
    const model = Object.values(VOLCANO_VIDEO_MODELS).find((item) => item.apiModelId === payload.model);
    if (!model) throw new Error("WaveSpeed Seedance 模型路径无效。");
    const body = { ...payload };
    delete body.model;
    if (body.image) body.image = await uploadDataUrl(body.image);
    for (const field of ["reference_images", "reference_videos", "reference_audios"]) {
      if (Array.isArray(body[field])) body[field] = await Promise.all(body[field].map(uploadDataUrl));
    }
    const hasReferences = ["reference_images", "reference_videos", "reference_audios"].some((field) => body[field]?.length);
    const mode = body.image ? "image-to-video" : hasReferences ? "reference-to-video" : "text-to-video";
    return request(`${base}${API_PATH}/${model.apiModelId}/${mode}`, { method: "POST", body });
  }

  return Object.freeze({
    createTask,
    getTask: (id) => request(`${base}${API_PATH}/predictions/${encodeURIComponent(String(id))}/result`),
    deleteTask: async () => {
      const error = new Error("WaveSpeed 不支持取消已经开始的生成任务。");
      error.statusCode = 409;
      throw error;
    },
  });
}
