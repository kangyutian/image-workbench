export const VOLCANO_VIDEO_API_BASE_URL = "https://zhenze-huhehaote.cmecloud.cn";
export const VOLCANO_VIDEO_MODELS = Object.freeze({
  "doubao-seedance-2.0": Object.freeze({ label: "Seedance 2.0", minDuration: 4, maxDuration: 15 }),
  "doubao-seedance-2.5": Object.freeze({ label: "Seedance 2.5", minDuration: 4, maxDuration: 30 }),
});

const RATIOS = new Set(["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"]);
const RESOLUTIONS = new Set(["480p", "720p", "1080p"]);
const TASKS_PATH = "/api/v3/contents/generations/tasks";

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
  if (RATIOS.has(input.ratio)) defaults.ratio = input.ratio;
  if (RESOLUTIONS.has(input.resolution)) defaults.resolution = input.resolution;
  if (input.duration !== undefined && input.duration !== null && input.duration !== "") defaults.duration = Number(input.duration);
  if (defaults.model === "doubao-seedance-2.5" && defaults.firstFrameImage) defaults.ratio = "adaptive";
  return defaults;
}

export function validateVolcanoVideoInput(input = {}) {
  const normalized = normalizeVolcanoVideoInput(input);
  const model = VOLCANO_VIDEO_MODELS[normalized.model] || VOLCANO_VIDEO_MODELS["doubao-seedance-2.0"];
  const errors = [];
  if (!Object.hasOwn(VOLCANO_VIDEO_MODELS, normalized.model)) errors.push("请选择有效的 Seedance 模型。");
  if (!normalized.prompt) errors.push("请输入提示词。");
  if (normalized.prompt.length > 2000) errors.push("提示词不能超过 2000 个字符。");
  if (!Number.isInteger(normalized.duration) || (normalized.duration !== -1 && (normalized.duration < model.minDuration || normalized.duration > model.maxDuration))) {
    errors.push(`${model.label} 时长须为 ${model.minDuration}–${model.maxDuration} 秒，或选择智能时长。`);
  }
  if (input.ratio !== undefined && !RATIOS.has(input.ratio)) errors.push("视频比例无效。");
  if (input.resolution !== undefined && !RESOLUTIONS.has(input.resolution)) errors.push("视频分辨率无效。");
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
    if (!Array.isArray(input.referenceImages) || input.referenceImages.length > 5) errors.push("参考图片最多上传 5 张。");
    else {
      if (input.firstFrameImage && input.referenceImages.length) errors.push("首帧和参考图不能同时使用。");
      if (input.referenceImages.some(image => !image || !/^[A-Za-z0-9_-]{1,100}$/.test(String(image.stagedUploadId || "")) || !String(image.mimeType || "").startsWith("image/") || !Number.isFinite(Number(image.size)) || Number(image.size) <= 0 || Number(image.size) >= 30 * 1024 * 1024)) errors.push("参考图片无效，请重新上传。");
      if (input.referenceImages.reduce((total, image) => total + Number(image?.size || 0), 0) > 40 * 1024 * 1024) errors.push("参考图片合计不能超过 40MB。");
    }
  }
  return errors;
}

export function volcanoVideoPayloadFor(input = {}, safetyIdentifier = "", firstFrameDataUrl = "", referenceDataUrls = []) {
  const normalized = normalizeVolcanoVideoInput(input);
  const errors = validateVolcanoVideoInput(input);
  if (errors.length) throw new Error(errors[0]);
  if (normalized.firstFrameImage && !firstFrameDataUrl) throw new Error("首帧图片暂时不可用，请重新上传后再试。");
  if (firstFrameDataUrl && !/^data:image\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n]+$/i.test(firstFrameDataUrl)) {
    throw new Error("首帧图片数据无效，请重新上传后再试。");
  }
  const content = [{ type: "text", text: normalized.prompt }];
  if (firstFrameDataUrl) {
    content.push({ type: "image_url", image_url: { url: firstFrameDataUrl }, role: "first_frame" });
  }
  if ((normalized.referenceImages || []).length !== referenceDataUrls.length || referenceDataUrls.some(url => !/^data:image\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n]+$/i.test(url))) throw new Error("参考图片数据无效，请重新上传。");
  for (const url of referenceDataUrls) content.push({ type: "image_url", image_url: { url }, role: "reference_image" });
  const payload = {
    model: normalized.model,
    content,
    resolution: normalized.resolution,
    ratio: normalized.ratio,
    duration: normalized.duration,
    generate_audio: normalized.generateAudio,
    watermark: false,
  };
  const identifier = String(safetyIdentifier || "").slice(0, 64);
  if (identifier) payload.safety_identifier = identifier;
  return payload;
}

export function volcanoVideoStatus(status) {
  if (status === "queued") return "queued";
  if (status === "succeeded") return "done";
  if (status === "failed" || status === "expired") return "error";
  if (status === "cancelled") return "cancelled";
  return "running";
}

export function createVolcanoVideoClient({
  apiKey,
  baseUrl = VOLCANO_VIDEO_API_BASE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30_000,
} = {}) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("移动云 Seedance API Key 未配置。");
  const endpoint = new URL(baseUrl);
  if (endpoint.protocol !== "https:") throw new Error("移动云 API 地址必须使用 HTTPS。");
  if (endpoint.pathname !== "/" || endpoint.search || endpoint.hash) throw new Error("移动云 API 地址只能包含主机名。");
  if (typeof fetchImpl !== "function") throw new Error("当前运行环境不支持 HTTP 请求。");
  const base = endpoint.toString().replace(/\/$/, "");

  async function request(path, { method = "GET", body } = {}) {
    const response = await fetchImpl(`${base}${TASKS_PATH}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload?.error?.message || payload?.message || `移动云 Seedance 请求失败（HTTP ${response.status}）。`);
      error.statusCode = response.status;
      error.providerCode = payload?.error?.code || null;
      throw error;
    }
    return payload;
  }

  return Object.freeze({
    createTask: (body) => request("", { method: "POST", body }),
    getTask: (id) => request(`/${encodeURIComponent(String(id))}`),
    deleteTask: (id) => request(`/${encodeURIComponent(String(id))}`, { method: "DELETE" }),
  });
}
