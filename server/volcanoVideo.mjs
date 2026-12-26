import { Agent, request as httpsRequest } from "node:https";

export const VOLCANO_VIDEO_API_BASE_URL = "https://ark.cn-beijing.volces.com";
export const VOLCANO_VIDEO_MODELS = Object.freeze({
  "doubao-seedance-2.0": Object.freeze({ apiModelId: "doubao-seedance-2-0-260128", label: "Seedance 2.0", minDuration: 4, maxDuration: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, maxReferenceVideoDuration: 15, maxTotalReferenceVideoDuration: 15, resolutions: ["480p", "720p", "1080p"] }),
  "doubao-seedance-2.0-fast": Object.freeze({ apiModelId: "doubao-seedance-2-0-fast-260128", label: "Seedance 2.0 Fast", minDuration: 4, maxDuration: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, maxReferenceVideoDuration: 15, maxTotalReferenceVideoDuration: 15, resolutions: ["480p", "720p"] }),
  "doubao-seedance-2.0-mini": Object.freeze({ apiModelId: "doubao-seedance-2-0-mini-260615", label: "Seedance 2.0 Mini", minDuration: 4, maxDuration: 15, maxImages: 9, maxVideos: 3, maxAudios: 3, maxReferenceVideoDuration: 15, maxTotalReferenceVideoDuration: 15, resolutions: ["480p", "720p"] }),
  "doubao-seedance-2.5": Object.freeze({ apiModelId: "doubao-seedance-2-5-260628", label: "Seedance 2.5", minDuration: 4, maxDuration: 30, maxImages: 30, maxVideos: 10, maxAudios: 10, maxReferenceVideoDuration: 30, maxTotalReferenceVideoDuration: 30, resolutions: ["480p", "720p", "1080p"] }),
  "doubao-seedance-2.5-flash": Object.freeze({ apiModelId: "doubao-seedance-2-5-flash-261115", label: "Seedance 2.5 Flash", minDuration: 4, maxDuration: 30, maxImages: 10, maxVideos: 5, maxAudios: 5, maxReferenceVideoDuration: 30, maxTotalReferenceVideoDuration: 30, resolutions: ["480p", "720p"] }),
});

export const CME_VIDEO_API_BASE_URL = "https://zhenze-huhehaote.cmecloud.cn";
const cmeModelIds = {
  // MoMA's video API lists Flash even when /v1/models omits it, and rejects the catalog's gdmz/ prefix.
  // https://ecloud.10086.cn/op-help-center/doc/article/100962
  "doubao-seedance-2.0": "doubao-seedance-2.0",
  "doubao-seedance-2.5": "doubao-seedance-2.5",
  "doubao-seedance-2.5-flash": "doubao-seedance-2.5-flash",
};
export const CME_VIDEO_MODELS = Object.freeze(Object.fromEntries(Object.entries(VOLCANO_VIDEO_MODELS).map(
  ([id, model]) => [id, Object.freeze({ ...model, apiModelId: cmeModelIds[id] || null })],
)));

const cmeAgent = new Agent({ keepAlive: true, maxSockets: 8 });

export function cmeVideoFetch(url, { method, headers, body, signal, timings }) {
  // The MoMA gateway resolves to both families, but this server reaches it over IPv4.
  // Allow the normal HTTPS connection timeout instead of the short family-probing timeout.
  const requestHeaders = body === undefined ? headers : { ...headers, "Content-Length": Buffer.byteLength(body) };
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, { method, headers: requestHeaders, signal, family: 4, agent: cmeAgent }, (response) => {
      resolve({
        status: response.statusCode,
        ok: response.statusCode >= 200 && response.statusCode < 300,
        async json() {
          const chunks = [];
          for await (const chunk of response) chunks.push(chunk);
          return JSON.parse(Buffer.concat(chunks).toString("utf8"));
        },
      });
    });
    if (timings) {
      request.on("socket", socket => {
        if (socket.connecting) socket.once("secureConnect", () => { timings.connectedMs = Date.now()-timings.start; });
        else timings.connectedMs = 0;
      });
      request.once("finish", () => { timings.uploadedMs = Date.now()-timings.start; });
      request.once("response", () => { timings.headersMs = Date.now()-timings.start; });
    }
    request.once("error", reject);
    request.end(body);
  });
}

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

export function validateVolcanoVideoInput(input = {}, referenceVideoDurations = null, models = VOLCANO_VIDEO_MODELS) {
  const normalized = normalizeVolcanoVideoInput(input);
  const selectedModel = models[normalized.model];
  const model = selectedModel || models["doubao-seedance-2.0"];
  const errors = [];
  if (!selectedModel) errors.push("请选择有效的 Seedance 模型。");
  else if (!selectedModel.apiModelId) errors.push(`${selectedModel.label}目前未在此账号的上游模型目录中提供。`);
  const referenceCount = (normalized.references || []).length + (normalized.referenceImages || []).length + Number(Boolean(normalized.firstFrameImage));
  if (!normalized.prompt && referenceCount === 0) errors.push("请输入提示词或添加参考素材。");
  if (normalized.prompt.length > 2000) errors.push("提示词不能超过 2000 个字符。");
  if (!Number.isInteger(normalized.duration) || (normalized.duration !== -1 && (normalized.duration < model.minDuration || normalized.duration > model.maxDuration))) {
    errors.push(`${model.label} 时长须为 ${model.minDuration}–${model.maxDuration} 秒，或选择智能时长。`);
  }
  if (input.references !== undefined && !Array.isArray(input.references)) errors.push("参考素材无效。");
  const references = normalized.references || [];
  for (const [type, limit] of [["image", model.maxImages], ["video", model.maxVideos], ["audio", model.maxAudios]]) {
    const stagedCount = type === "image" ? (normalized.referenceImages || []).length + Number(Boolean(normalized.firstFrameImage)) : 0;
    if (references.filter((item) => item.type === type).length + stagedCount > limit) errors.push(`${model.label}最多支持 ${limit} 个${type === "image" ? "图片" : type === "video" ? "视频" : "音频"}参考素材。`);
  }
  if (Array.isArray(referenceVideoDurations)) {
    const videoReferences = references.filter((item) => item.type === "video");
    if (referenceVideoDurations.length !== videoReferences.length) {
      errors.push("参考视频时长信息不完整，请重新上传素材。");
    } else {
      const knownDurations = referenceVideoDurations.filter((duration) => duration !== null);
      for (const duration of knownDurations) {
        if (!Number.isFinite(Number(duration)) || Number(duration) < 2 || Number(duration) > model.maxReferenceVideoDuration) {
          errors.push(`${model.label}单个参考视频时长须为 2–${model.maxReferenceVideoDuration} 秒。`);
          break;
        }
      }
      if (knownDurations.every((duration) => Number.isFinite(Number(duration)))
        && knownDurations.reduce((sum, duration) => sum + Number(duration), 0) > model.maxTotalReferenceVideoDuration) {
        errors.push(`${model.label}参考视频总时长不能超过 ${model.maxTotalReferenceVideoDuration} 秒。`);
      }
    }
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

function validStagedImageUrl(url, models) {
  if (typeof url !== "string") return false;
  if (/^data:image\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n]+$/i.test(url)) return true;
  // Only server-resolved MoMA images may use the temporary provider route.
  return models === CME_VIDEO_MODELS && /^https:\/\/[a-z0-9.-]+(?::\d+)?\/workbench\/_provider\/video-images\/[\w-]+\/\d{1,2}\?token=[\w-]+\.[\w-]+$/i.test(url);
}

export function volcanoVideoPayloadFor(input = {}, safetyIdentifier = "", firstFrameDataUrl = "", referenceDataUrls = [], resolvedReferences = [], models = VOLCANO_VIDEO_MODELS) {
  const normalized = normalizeVolcanoVideoInput(input);
  const errors = validateVolcanoVideoInput(input, null, models);
  if (errors.length) throw new Error(errors[0]);
  const apiModelId = models[normalized.model].apiModelId;
  if (normalized.firstFrameImage && !firstFrameDataUrl) throw new Error("首帧图片暂时不可用，请重新上传后再试。");
  if (firstFrameDataUrl && !validStagedImageUrl(firstFrameDataUrl, models)) {
    throw new Error("首帧图片数据无效，请重新上传后再试。");
  }
  const content = normalized.prompt ? [{ type: "text", text: normalized.prompt }] : [];
  if (firstFrameDataUrl) {
    content.push({ type: "image_url", image_url: { url: firstFrameDataUrl }, role: "first_frame" });
  }
  if ((normalized.referenceImages || []).length !== referenceDataUrls.length || referenceDataUrls.some(url => !validStagedImageUrl(url, models))) throw new Error("参考图片数据无效，请重新上传。");
  for (const url of referenceDataUrls) content.push({ type: "image_url", image_url: { url }, role: "reference_image" });
  const references = normalized.references || [];
  if (references.length !== resolvedReferences.length) throw new Error("参考素材数据不完整，请重新选择素材后再试。");
  for (const [index, reference] of references.entries()) {
    const url = resolvedReferences[index];
    if (typeof url !== "string" || !/^https:\/\//i.test(url)) throw new Error("参考素材链接无效。");
    const field = `${reference.type}_url`;
    content.push({ type: field, [field]: { url }, role: reference.role || `reference_${reference.type}` });
  }
  const payload = {
    model: apiModelId,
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

const taskStatuses = new Map([
  ["queued", "queued"], ["running", "running"], ["succeeded", "done"], ["completed", "done"],
  ["failed", "error"], ["expired", "error"], ["cancelled", "cancelled"],
]);

export function volcanoVideoStatus(status) {
  return taskStatuses.get(status) || "running";
}

export function volcanoVideoUrlFrom(value) {
  if (!value || typeof value !== "object") return "";
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = volcanoVideoUrlFrom(item);
      if (found) return found;
    }
    return "";
  }
  for (const key of ["video_url", "videoUrl", "output_url", "url"]) {
    if (typeof value[key] === "string" && value[key].trim()) return value[key].trim();
  }
  for (const key of ["content", "output", "data", "video", "result"]) {
    const found = volcanoVideoUrlFrom(value[key]);
    if (found) return found;
  }
  return "";
}

const invalidQuery = () => new Error("上游视频任务查询响应无效。");

// Creation receipts may contain just an ID. A status GET must identify a known
// state for the requested task before it can replace the last good receipt.
export function validateVolcanoVideoQuery(data, id) {
  const status = typeof data?.status === "string" && taskStatuses.get(data.status.toLowerCase());
  if (!status || Array.isArray(data)) throw invalidQuery();
  for (const value of [data.id, data.task_id]) {
    if (value === undefined) continue;
    if (typeof value !== "string" && !Number.isSafeInteger(value)) throw invalidQuery();
    if (String(value) !== String(id)) throw invalidQuery();
  }
  if (status === "done" && !volcanoVideoUrlFrom(data)) throw invalidQuery();
  return data;
}

export function createVolcanoVideoClient({
  apiKey,
  baseUrl = VOLCANO_VIDEO_API_BASE_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = 30_000, onTiming,
} = {}) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("火山方舟 API Key 未配置。");
  const endpoint = new URL(baseUrl);
  if (endpoint.protocol !== "https:") throw new Error("火山方舟 API 地址必须使用 HTTPS。");
  if (endpoint.pathname !== "/" || endpoint.search || endpoint.hash) throw new Error("火山方舟 API 地址只能包含主机名。");
  if (typeof fetchImpl !== "function") throw new Error("当前运行环境不支持 HTTP 请求。");
  const base = endpoint.toString().replace(/\/$/, "");

  function redactKey(value) {
    return typeof value === "string" ? value.replaceAll(key, "[redacted]").replace(/([?&]token=)[\w.-]+/gi, "$1[redacted]") : value;
  }

  async function request(path, { method = "GET", body, deadlineMs = timeoutMs } = {}) {
    const encoded = body === undefined ? undefined : JSON.stringify(body);
    const timings = { start: Date.now() };
    let response, payload;
    try {
      response = await fetchImpl(base + TASKS_PATH + path, {
        method, headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
        ...(encoded === undefined ? {} : { body: encoded }),
        signal: AbortSignal.timeout(deadlineMs), redirect: "error", timings,
      });
      payload = await response.json().catch(() => ({}));
    } catch (error) {
      if (["AbortError","TimeoutError"].includes(error.name)) {
        const stage = method !== "POST" ? "查询上游状态" : timings.connectedMs != null && timings.uploadedMs == null ? "向上游传输素材" : "等待上游提交回执";
        throw new Error(stage + "超时（" + Math.round(deadlineMs/1000) + " 秒）。");
      }
      throw error;
    } finally {
      if (method === "POST") {
        const { start, connectedMs, uploadedMs, headersMs } = timings;
        onTiming?.({ bytes: Buffer.byteLength(encoded || ""), totalMs: Date.now()-start, status: response?.status || 0,
          connectedMs, uploadMs: uploadedMs == null ? undefined : uploadedMs-(connectedMs || 0),
          waitMs: uploadedMs == null ? undefined : (headersMs ?? Date.now()-start)-uploadedMs });
      }
    }
    if (typeof payload?.message === "string") payload.message = redactKey(payload.message);
    if (typeof payload?.error?.message === "string") payload.error.message = redactKey(payload.error.message);
    if (typeof payload?.error?.code === "string") payload.error.code = redactKey(payload.error.code);
    if (!response.ok) {
      const error = new Error(payload?.error?.message || payload?.message || `火山方舟视频请求失败（HTTP ${response.status}）。`);
      error.statusCode = response.status;
      error.providerCode = payload?.error?.code || null;
      if (base === CME_VIDEO_API_BASE_URL && body?.model === "doubao-seedance-2.5-flash"
        && (error.providerCode === "InvalidEndpointOrModel.NotFound" || /model not found/i.test(error.message))) {
        error.message = "移动云当前无法提供 Seedance 2.5 Flash，请管理员核对该账号的模型订购状态和 Key 权限。";
      }
      throw error;
    }
    return payload;
  }

  return Object.freeze({
    recentTasks: async () => {
      const data = await request("?page_size=100", { deadlineMs: Math.min(timeoutMs, 15_000) });
      if (!Array.isArray(data?.items)) throw invalidQuery();
      return data;
    },
    createTask: (body) => request("", { method: "POST", body }),
    getTask: async (id) => {
      const data = validateVolcanoVideoQuery(await request(`/${encodeURIComponent(String(id))}`), id);
      if (volcanoVideoStatus(data.status.toLowerCase()) === "done") {
        let url;
        try { url = new URL(volcanoVideoUrlFrom(data)); } catch { throw invalidQuery(); }
        if (url.protocol !== "https:" || url.username || url.password) throw invalidQuery();
      }
      return data;
    },
    deleteTask: (id) => request(`/${encodeURIComponent(String(id))}`, { method: "DELETE" }),
  });
}
