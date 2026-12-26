import { WorkbenchDatabase } from "./server/workbenchDatabase.mjs";
import { createServer } from "node:http";
import { open as openFile, unlink as unlinkFile } from "node:fs/promises";
import { chmodSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { extname, join, normalize, resolve } from "node:path";
import ffmpegPath from "ffmpeg-static";
import ffprobePackage from "ffprobe-static";
import { recoveryAction, TaskScheduler } from "./server/taskScheduler.mjs";
import { accountIdForUsername, ensureAccountIds, migrateTaskAccountId, resolveSessionUser } from "./server/accountIdentity.mjs";
import {
  claimStagedUploadReferences,
  cleanupStagedImageFiles,
  cleanupStagedImages,
  fileForStagedMedia,
  safeStagedPath,
  publicTask,
  purgeExpiredStagedUploads,
  stageImagesLocally,
  uploadImagesInParallel,
  validateReferenceImageCount,
  validateWaveSpeedImageSize,
  publicProductSuite,
} from "./server/imageUploads.mjs";
import { TaskStore } from "./server/taskStore.mjs";
import { clientVideoModels, validateVideoInput, videoModelInfo, videoPayloadFor } from "./server/videoModels.mjs";
import { envKeyForModelRequest, grokImageModelInfo, grokPayloadFor, isGrokImageRequest, normalizeGrokImageInput, validateGrokImageInput } from "./server/grokModels.mjs";
import { envKeyForImage2Model, image2EndpointFor } from "./server/image2Models.mjs";
import { isKlingImageRequest, klingImageModelInfo, klingImagePayloadFor, normalizeKlingImageInput, requiresDedicatedKlingImageKey, validateKlingImageInput } from "./server/klingImageModels.mjs";
import { cutoutEndpointFor, cutoutEnvKey, cutoutPayloadFor, isCutoutRequest, normalizeCutoutInput, validateCutoutInput } from "./server/cutoutModels.mjs";
import { UsageLedger } from "./server/usageLedger.mjs";
import { costAccess, costAccessLevels, costScopeAllowed, inBillingPeriod, volcanoReport, videoCostForOwner, videoEstimatePricing } from "./server/volcanoCosts.mjs";
import { deductionsConfigured, readDeductions } from "./server/momaDeductions.mjs";
import { UsageSynchronizer } from "./server/usageSynchronizer.mjs";
import { normalizeUsageModule, normalizeUsageRange, summarizeUsage } from "./server/usageStats.mjs";
import { usageResponse } from "./server/usageApi.mjs";
import { predictionIdsFromResponse } from "./server/predictionResults.mjs";
import { cancelOrdinary, retryOrdinary, runOrdinaryTask, taskSlots } from "./server/ordinaryTasks.mjs";
import { PRODUCT_SUITE_MAX_PRODUCT_IMAGES, PRODUCT_SUITE_MODELS, PRODUCT_SUITE_SLOTS, buildProductSuitePrompts, normalizeProductSuiteInput, productSuiteGenerationPlan, productSuiteGenerationPrompt, productSuiteImageModel, productSuiteModelProfilePrompt, productSuiteReferenceImages, validateProductSuiteInput } from "./server/productSuiteModels.mjs";
import { analyzeModelReferenceImage } from "./server/modelReferenceAnalysis.mjs";
import { composeSubjectOnFixedBackground, imageBufferDataUrl, prepareComposedImageForUpload } from "./server/imageComposition.mjs";
import { canRecoverProductSuiteBackground, cutoutResultUrlForSuite } from "./server/productSuiteRecovery.mjs";
import { ProductSuiteStore } from "./server/productSuiteStore.mjs";
import { ProductSuitePromptSetStore } from "./server/productSuitePromptSetStore.mjs";
import { canManageProductSuitePromptSet, MAX_PRODUCT_SUITE_PROMPT_LENGTH, productSuitePromptSetView, resolveProductSuitePromptSelection, SYSTEM_PRODUCT_SUITE_PROMPT_SET_ID } from "./server/productSuitePromptSets.mjs";
import { createZipArchive } from "./server/productSuiteArchive.mjs";
import { fetchWithRetry, isTransientFetchError } from "./server/wavespeedTransport.mjs";
import { aspectRatiosFor } from "./server/imageAspectRatios.mjs";
import { authenticateMcpRequest, mcpConfigFromEnv, usersWithMcpService } from "./server/mcpAuth.mjs";
import { handleMcpHttpRequest } from "./server/mcpHttp.mjs";
import { createMcpServer } from "./server/mcpServer.mjs";
import { createMcpOperations } from "./server/mcpOperations.mjs";
import { McpIdempotencyStore } from "./server/mcpIdempotency.mjs";
import { MCP_MAX_IMAGE_BYTES, McpUploadStore, claimUpload, createUploadTicket, markUploadReady, mediaFromUpload, publicUpload, purgeExpiredMcpUploads, uploadTokenMatches, writeUploadBody } from "./server/mcpUploads.mjs";
import { issueDownloadToken, verifyDownloadToken } from "./server/mcpDownloads.mjs";
import { VideoRemixStore } from "./server/videoRemixStore.mjs";
import { analyzeVideoFrames } from "./server/openaiVideoAnalysis.mjs";
import { extractAnalysisFrames, frameDataUrl, probeVideo } from "./server/videoProbe.mjs";
import { mediaAbsolutePath, receiveVideoUpload, removeVideoRemixDirectory, resolveProjectMediaPath } from "./server/videoRemixUploads.mjs";
import { VIDEO_REMIX_ASPECT_RATIOS, VIDEO_REMIX_IMAGE_MODELS, VIDEO_REMIX_LIMITS, VIDEO_REMIX_VIDEO_MODELS, invalidateShotAfterPromptEdit, normalizeVideoRemixSettings, publicVideoRemixProject, recomputeVideoRemixStatus, validateVideoRemixDraft } from "./shared/videoRemixModels.mjs";
import { allStoryboardShotsApproved, imageRequestForShot, remixTaskMetadata, syncRemixTaskResult, videoRequestForShot } from "./server/videoRemixOrchestrator.mjs";
import { canUseVolcanoVideo, isVolcanoVideoTask, isVolcanoVideoTaskInput, withVolcanoVideoAccess } from "./server/volcanoVideoAccess.mjs";
import { canUseModule, moduleForTask, modulesForUser, validateModuleSelection } from "./server/modulePermissions.mjs";
import { CME_VIDEO_API_BASE_URL, CME_VIDEO_MODELS, cmeVideoFetch, createVolcanoVideoClient, normalizeVolcanoVideoInput, validateVolcanoVideoInput, volcanoVideoStatus, volcanoVideoPayloadFor, VOLCANO_VIDEO_MODELS } from "./server/volcanoVideo.mjs";
import { runVolcanoVideoTask } from "./server/volcanoVideoWorker.mjs";
import { blocksBindingChange, createVolcanoBindings } from "./server/volcanoVideoCredentials.mjs";
import { createVolcanoAccountKeyStore } from "./server/volcanoVideoAccountKeys.mjs";
import { RESULT_RETENTION_MS, createVolcanoVideoResultStore, pruneVolcanoVideoResults } from "./server/volcanoVideoResults.mjs";
import { createVideoGallery, galleryPoster } from "./server/volcanoVideoGallery.mjs";
import { createVideoLinks, videoFileVersion } from "./server/volcanoDownloadLinks.mjs";
import { AssetLibrary, canViewAsset, inspectAssetFile, validateAssetMetadata } from "./server/assetLibrary.mjs";
import { createVideoUploads } from "./server/videoUploads.mjs";
import { createSignedAssetUrl, createSignedVideoImageUrl, verifySignedAssetToken, verifySignedVideoImage } from "./server/assetAccess.mjs";
import { VideoTemplateStore } from "./server/videoTemplates.mjs";
import { VideoCanvasStore, validateCanvasClips, validateCanvasGraph } from "./server/videoCanvas.mjs";
import { recoverSuites, restoreExports, cleanupExports, matchingSubmission } from "./server/restartRepair.mjs";
import { renderVideoCanvas } from "./server/videoCanvasExport.mjs";

const port = Number(process.env.PORT || 5173);
const host = String(process.env.HOST || "0.0.0.0");
const root = resolve("dist");
const wavespeedBaseUrl = "https://api.wavespeed.ai/api/v3";
const maxJsonBytes = 120 * 1024 * 1024;
const maxImportedImageBytes = 30 * 1024 * 1024;
const usersFile = resolve("data", "users.json");
const volcanoAccountKeyStore = createVolcanoAccountKeyStore(resolve("data", "volcano-account-keys.master"));
const tasksFile = resolve("data", "tasks.json");
const stagedUploadsFile = resolve("data", "staged-uploads.json");
const mcpUploadsFile = resolve("data", "mcp-uploads.json");
const mcpIdempotencyFile = resolve("data", "mcp-idempotency.json");
const usageLedgerFile = resolve("data", "usage-ledger.json");
const productSuitesFile = resolve("data", "product-suites.json");
const productSuitePromptSetsFile = resolve("data", "product-suite-prompt-sets.json");
const videoRemixesFile = resolve("data", "video-remixes.json");
const stagedImagesRoot = resolve("data", "staged-images");
const mcpUploadsRoot = resolve("data", "mcp-uploads");
const videoRemixMediaRoot = resolve("data", "video-remix-media");
const volcanoVideoResultsRoot = resolve("data", "volcano-video-results");
const assetFilesRoot = resolve("data", "assets");
const videoCanvasExportsRoot = resolve("data", "video-canvas-exports");
const storeVolcanoVideoResult = createVolcanoVideoResultStore({ root: volcanoVideoResultsRoot });
const maxReferenceImages = 10;
const stagedUploadCleanupIntervalMs = 60 * 60 * 1000;
const sessionMaxAgeSeconds = 7 * 24 * 60 * 60;
const predictionRequests = new Map();

loadLocalEnv();
const mcpConfig = mcpConfigFromEnv();
const databaseFile = resolve("data", "workbench.sqlite");
const database = process.env.WORKBENCH_STORAGE === "sqlite" || existsSync(databaseFile) || existsSync(databaseFile + ".ready")
  ? new WorkbenchDatabase(databaseFile, {atomicStartup:true}) : null;
const taskStore = new TaskStore({ file: tasksFile, database });
const assetLibrary = new AssetLibrary({ file: resolve("data", "assets.json") });
const videoTemplates = new VideoTemplateStore({ file: resolve("data", "video-templates.json") });
const videoCanvases = new VideoCanvasStore({ file: resolve("data", "video-canvases.json") });
const canvasExportStore = new TaskStore({file: resolve("data","canvas-exports.json"), database});
const videoCanvasExportJobs = restoreExports(videoCanvasExportsRoot, canvasExportStore, videoCanvases.items);
setInterval(() => {
  try { cleanupExports(videoCanvasExportsRoot, canvasExportStore, videoCanvasExportJobs); }
  catch { console.warn("[canvas] export cleanup failed"); }
}, 60*60*1000).unref();
const productSuiteStore = new ProductSuiteStore({ file: productSuitesFile });
const productSuitePromptSetStore = new ProductSuitePromptSetStore({ file: productSuitePromptSetsFile });
const videoRemixStore = new VideoRemixStore({ file: videoRemixesFile });
const stagedUploadStore = new TaskStore({ file: stagedUploadsFile });
const videoUploads = createVideoUploads({ root: resolve("data", "video-upload-parts"), publish: publishVideoUpload });
const mcpUploadStore = new McpUploadStore({ file: mcpUploadsFile });
const mcpIdempotencyStore = new McpIdempotencyStore({ file: mcpIdempotencyFile, database });
const usageLedger = new UsageLedger({ file: usageLedgerFile, database });
const taskScheduler = new TaskScheduler({
  maxConcurrent: Number(process.env.WORKBENCH_MAX_CONCURRENT_GENERATIONS || 2),
  run: executeWorkbenchTask,
});
const usageSynchronizer = new UsageSynchronizer({
  ledger: usageLedger,
  keyForEntry: usageEnvKeyForEntry,
  apiKeyForEnvKey: billingApiKeyForEnvKey,
  baseUrl: wavespeedBaseUrl,
});

function cleanupExpiredStagedUploads() {
  try { videoUploads.cleanup(); }
  catch { console.warn("[video] incomplete upload cleanup failed"); }
  try {
    const retained = new Set();
    for (const task of taskStore.list()) {
      if (!isVolcanoVideoTask(task)) continue;
      if (["queued","running","cancel_requested"].includes(task.status) || Date.now()-Date.parse(task.updatedAt || task.createdAt) < 30*86400000) {
        retained.add(task.id);
        if (task.retryOf) retained.add(task.retryOf);
      }
    }
    purgeExpiredStagedUploads({ store: stagedUploadStore, root: stagedImagesRoot, retained });
  } catch (error) {
    console.warn("Unable to clean expired staged uploads", error instanceof Error ? error.message : error);
  }
}

function cleanupExpiredMcpUploads() {
  try {
    purgeExpiredMcpUploads({ store: mcpUploadStore, root: mcpUploadsRoot });
  } catch (error) {
    console.warn("Unable to clean expired MCP uploads", error instanceof Error ? error.message : error);
  }
}

function cleanupExpiredVolcanoVideoResults() {
  try {
    pruneVolcanoVideoResults({ root: volcanoVideoResultsRoot });
  } catch (error) {
    console.warn("Unable to clean expired Seedance video results", error instanceof Error ? error.message : error);
  }
}

cleanupExpiredStagedUploads();
cleanupExpiredMcpUploads();
cleanupExpiredVolcanoVideoResults();
const stagedUploadCleanupTimer = setInterval(() => {
  cleanupExpiredStagedUploads();
  cleanupExpiredMcpUploads();
}, stagedUploadCleanupIntervalMs);
stagedUploadCleanupTimer.unref();
const volcanoVideoResultCleanupTimer = setInterval(cleanupExpiredVolcanoVideoResults, 24 * 60 * 60 * 1000);
volcanoVideoResultCleanupTimer.unref();

function usersStore() {
  if (!existsSync(usersFile)) {
    const username = String(process.env.WORKBENCH_ADMIN_USERNAME || "").trim();
    const password = String(process.env.WORKBENCH_ADMIN_PASSWORD || "");
    if (!username || !password) return { users: [] };
    const initial = {
      users: [
        {
          username,
          accountId: randomBytes(16).toString("hex"),
          passwordHash: hashPassword(password),
          role: "admin",
          createdAt: new Date().toISOString(),
          lastLoginAt: null,
        },
      ],
    };
    writeUsersStore(initial);
    return initial;
  }

  const parsed = JSON.parse(readFileSync(usersFile, "utf8"));
  if (!Array.isArray(parsed?.users) || parsed.users.some(user => !user?.username || !user.passwordHash) ||
      new Set(parsed.users.map(user => user.username)).size !== parsed.users.length) throw new Error("账号文件格式异常，已停止写入。");
  const normalized = ensureAccountIds(parsed.users, () => randomBytes(16).toString("hex"));
  const store = { users: normalized.users };
  if (normalized.changed) writeUsersStore(store);
  return store;
}

function writeUsersStore(store) {
  mkdirSync(resolve("data"), { recursive: true });
  const temporary = `${usersFile}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(store, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, usersFile);
}

function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const digest = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${digest}`;
}

function passwordMatches(password, passwordHash) {
  const [salt, expected] = String(passwordHash || "").split(":");
  if (!salt || !expected) return false;
  const actual = scryptSync(password, salt, 64).toString("hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  const actualBuffer = Buffer.from(actual, "hex");
  return expectedBuffer.length === actualBuffer.length && timingSafeEqual(expectedBuffer, actualBuffer);
}

function sessionSecret() {
  return String(process.env.WORKBENCH_SESSION_SECRET || "");
}

function signSession(payload) {
  return createHmac("sha256", sessionSecret()).update(payload).digest("base64url");
}

function sessionForUser(user) {
  if (!sessionSecret()) return null;
  const payload = Buffer.from(
    JSON.stringify({ username: user.username, accountId: user.accountId, role: user.role, exp: Math.floor(Date.now() / 1000) + sessionMaxAgeSeconds }),
  ).toString("base64url");
  return `${payload}.${signSession(payload)}`;
}

function currentUser(req) {
  if (!sessionSecret()) return null;
  const cookies = Object.fromEntries(
    String(req.headers.cookie || "")
      .split(";")
      .map((part) => part.trim().split(/=(.*)/s))
      .filter(([key]) => key),
  );
  const token = cookies.workbench_session;
  if (!token || !token.includes(".")) return null;
  const [payload, signature] = token.split(".");
  const expected = signSession(payload);
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!session?.username || !session?.role || Number(session.exp) < Date.now() / 1000) return null;
    const user = resolveSessionUser(session, usersStore().users);
    return user ? { username: user.username, accountId: user.accountId, role: user.role, modules: modulesForUser(user), volcanoVideoEnabled: canUseVolcanoVideo(user), volcanoCostAccess:costAccess(user) } : null;
  } catch {
    return null;
  }
}

function cookieForSession(token, req) {
  const secure = true;
  return `workbench_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${sessionMaxAgeSeconds}${secure ? "; Secure" : ""}`;
}

function clearSessionCookie(req) {
  const secure = true;
  return `workbench_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

function publicUser(user) {
  return { username: user.username, accountId: user.accountId, role: user.role, modules: modulesForUser(user), volcanoVideoEnabled: canUseVolcanoVideo(user), volcanoCostAccess:costAccess(user), createdAt: user.createdAt, lastLoginAt: user.lastLoginAt || null };
}

function migrateStoredAccountIds() {
  const users = usersStore().users;
  for (const task of taskStore.list()) {
    const migrated = migrateTaskAccountId(task, users);
    if (migrated !== task) taskStore.patch(task.id, { accountId: migrated.accountId });
  }
  usageLedger.migrateAccountIds((username) => accountIdForUsername(users, username));
}

migrateStoredAccountIds();
if (database) {
  const summary = usageLedger.repairVideoUsage(taskStore.list());
  database.finishStartup();
  console.info("[usage] official video", summary);
}

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
};

const nanoEndpoints = {
  "nano-banana-2-fast": {
    text: "google/nano-banana-2/text-to-image-fast",
    edit: "google/nano-banana-2/edit-fast",
  },
  "nano-banana-2": {
    text: "google/nano-banana-2/text-to-image",
    edit: "google/nano-banana-2/edit",
  },
  "nano-banana-pro": {
    text: "google/nano-banana-pro/text-to-image",
    edit: "google/nano-banana-pro/edit",
  },
  "nano-banana-pro-edit-multi": {
    edit: "google/nano-banana-pro/edit-multi",
  },
};

const commonResolutions = ["1k", "2k", "4k"];
const fastResolutions = ["2k", "4k"];

function isEditMultiRequest(request = {}) {
  return request.provider === "nanobanana" && request.nanoModel === "nano-banana-pro-edit-multi";
}

function allowedAspectRatiosFor(request = {}) {
  if (isGrokImageRequest(request)) return grokImageModelInfo(request.nanoModel)?.aspectRatio || [];
  if (isKlingImageRequest(request)) return klingImageModelInfo(request.nanoModel)?.aspectRatio || [];
  return aspectRatiosFor(request);
}

function allowedResolutionsFor(request = {}) {
  if (isGrokImageRequest(request)) return grokImageModelInfo(request.nanoModel)?.resolution || [];
  if (isKlingImageRequest(request)) return klingImageModelInfo(request.nanoModel)?.resolution || [];
  if (isEditMultiRequest(request)) return [];
  if (request.provider === "nanobanana" && request.nanoModel === "nano-banana-2-fast") return fastResolutions;
  return commonResolutions;
}

function normalizeRequestOptions(request = {}) {
  if (isGrokImageRequest(request)) {
    Object.assign(request, normalizeGrokImageInput(request));
    return request;
  }
  if (isKlingImageRequest(request)) {
    Object.assign(request, normalizeKlingImageInput(request));
    return request;
  }
  const aspects = allowedAspectRatiosFor(request);
  if (!aspects.includes(request.aspectRatio)) request.aspectRatio = aspects[0];

  const resolutions = allowedResolutionsFor(request);
  if (resolutions.length > 0 && !resolutions.includes(request.resolution)) request.resolution = resolutions[0];

  if (isEditMultiRequest(request)) request.count = 2;
  return request;
}

function loadLocalEnv() {
  const envPath = resolve(".env");
  if (!existsSync(envPath)) return;

  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator).trim();
    const value = trimmed.slice(separator + 1).trim().replace(/^['"]|['"]$/g, "");
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

function cleanApiKey(rawKey = "") {
  const keyMatch = rawKey.match(/[A-Za-z0-9._-]{20,}/);
  return (keyMatch?.[0] ?? rawKey)
    .replace(/^Bearer\s+/i, "")
    .replace(/[\s\u200B-\u200D\uFEFF]/g, "")
    .trim();
}

function envKeyForRequest(request = {}) {
  if (isCutoutRequest(request)) return cutoutEnvKey();
  if (request.provider === "image2") return envKeyForImage2Model(request.nanoModel);
  return envKeyForModelRequest(request);
}

function usageEnvKeyForEntry(entry = {}) {
  if (entry.credentialScope === "video-remix") return "WAVESPEED_VIDEO_REMIX_API_KEY";
  if (entry.kind === "image" && entry.modelId === "bria-extract-object") return cutoutEnvKey();
  if (entry.kind === "image" && entry.provider === "image2") return envKeyForImage2Model(entry.modelId);
  return envKeyForModelRequest(entry.kind === "video"
    ? { kind: "video", modelId: entry.modelId }
    : { kind: "image", provider: entry.provider, nanoModel: entry.modelId });
}

function billingApiKeyForEnvKey(envKey) {
  return cleanApiKey(process.env[envKey] || process.env.WAVESPEED_API_KEY || "");
}

function wavespeedApiKeyFor(request = {}) {
  if (request.remixProjectId || request.remixStage) {
    const videoKey = cleanApiKey(process.env.WAVESPEED_VIDEO_REMIX_API_KEY || "");
    if (!videoKey) {
      const error = new Error("服务器未配置视频再生服务的 WaveSpeedAI API Key。请设置 WAVESPEED_VIDEO_REMIX_API_KEY。");
      error.statusCode = 500;
      throw error;
    }
    return { apiKey: videoKey, envKey: "WAVESPEED_VIDEO_REMIX_API_KEY" };
  }
  const envKey = envKeyForRequest(request);
  const modelKey = cleanApiKey(process.env[envKey] || "");
  const fallbackKey = cleanApiKey(process.env.WAVESPEED_API_KEY || "");
  if (requiresDedicatedKlingImageKey(request) && !modelKey) {
    const error = new Error(`服务器未配置该 Kling 图片模型的 WaveSpeedAI API Key。请设置 ${envKey}。`);
    error.statusCode = 500;
    throw error;
  }
  return {
    apiKey: modelKey || fallbackKey,
    envKey,
  };
}

function sendText(res, status, body, headers = {}) {
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    ...headers,
  });
  res.end(body);
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxJsonBytes) {
        reject(Object.assign(new Error("Request body is too large."), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolveBody(raw ? JSON.parse(raw) : {});
      } catch (error) {
        reject(Object.assign(error, { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function fileNameFromImageUrl(rawUrl, mimeType) {
  try {
    const parsed = new URL(rawUrl);
    const fromPath = parsed.pathname.split("/").filter(Boolean).pop() || "";
    const cleanName = decodeURIComponent(fromPath).replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "");
    if (cleanName) return cleanName.slice(0, 120);
  } catch {
    // Fall through to the MIME-based default.
  }

  const extensionByMime = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
  };
  return `imported-clothing.${extensionByMime[mimeType] || "png"}`;
}

async function handleImportImage(req, res) {
  try {
    const { url } = await readJsonBody(req);
    if (typeof url !== "string" || !/^https?:\/\//i.test(url.trim())) {
      sendJson(res, 400, { message: "请填写可公开访问的 http 或 https 图片链接。" });
      return;
    }

    const targetUrl = url.trim();
    const response = await fetch(targetUrl, {
      method: "GET",
      redirect: "follow",
      headers: {
        "user-agent": "AI-Image-Workbench/1.0",
        accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5",
      },
    });

    if (!response.ok) {
      sendJson(res, 502, { message: "图片链接无法读取，请换成本地上传或检查链接是否可公开访问。" });
      return;
    }

    const mimeType = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!mimeType.startsWith("image/")) {
      sendJson(res, 400, { message: "这个链接返回的不是图片，请换一个图片直链。" });
      return;
    }

    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > maxImportedImageBytes) {
      sendJson(res, 413, { message: "图片太大，请压缩图片或换成本地上传。" });
      return;
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxImportedImageBytes) {
      sendJson(res, 413, { message: "图片太大，请压缩图片或换成本地上传。" });
      return;
    }

    sendJson(res, 200, {
      image: {
        id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
        fileName: fileNameFromImageUrl(targetUrl, mimeType),
        dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
        mimeType,
        size: buffer.length,
      },
    });
  } catch {
    sendJson(res, 502, { message: "图片链接无法读取，请换成本地上传或检查链接是否可公开访问。" });
  }
}

function dataUrlToFile(image) {
  if (typeof image?.dataUrl !== "string") throw new Error("Invalid image data.");
  const match = image.dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw new Error(`图片 ${image.fileName || ""} 不是可上传的 dataURL。`);
  return {
    mimeType: match[1],
    buffer: Buffer.from(match[2], "base64"),
    fileName: image.fileName || "reference.png",
  };
}

async function wavespeedFetch(path, options = {}, request = {}) {
  const { apiKey, envKey } = wavespeedApiKeyFor(request);
  if (!apiKey) {
    const error = new Error(`服务器未配置该模型的 WaveSpeedAI API Key。请设置 ${envKey}，或设置通用 WAVESPEED_API_KEY。`);
    error.statusCode = 500;
    throw error;
  }

  let response;
  try {
    response = await fetchWithRetry(`${wavespeedBaseUrl}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        ...(options.headers || {}),
      },
    }, {
      // A media upload can be repeated safely; task-submission POST requests
      // must not be retried because WaveSpeed may have accepted and billed them.
      retryOnNetworkError: path === "/media/upload/binary",
    });
  } catch (error) {
    if (isTransientFetchError(error)) {
      const transportError = new Error("WaveSpeedAI 上游网络连接暂时中断，请稍后重试。", { cause: error });
      transportError.statusCode = 503;
      transportError.retryable = true;
      throw transportError;
    }
    throw error;
  }

  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { message: text };
  }

  if (!response.ok) {
    const message = body?.error || body?.message || `WaveSpeedAI request failed with ${response.status}`;
    const error = new Error(message);
    error.statusCode = response.status;
    error.rejectedBeforeAcceptance = [400,401,403,404,413,415,422,429].includes(response.status);
    throw error;
  }

  return body;
}

async function uploadImage(image, request) {
  if (typeof image?.dataUrl === "string" && /^https?:\/\//i.test(image.dataUrl)) {
    return image.dataUrl;
  }

  const file = dataUrlToFile(image);
  const form = new FormData();
  form.append("file", new Blob([file.buffer], { type: file.mimeType }), file.fileName);

  const body = await wavespeedFetch(
    "/media/upload/binary",
    {
      method: "POST",
      body: form,
    },
    request,
  );

  const url = body?.data?.download_url;
  if (!url) throw new Error("WaveSpeedAI 上传成功，但没有返回 download_url。");
  return url;
}

function endpointFor(request, hasImages) {
  if (isCutoutRequest(request)) return cutoutEndpointFor(request);
  if (isGrokImageRequest(request)) {
    const model = grokImageModelInfo(request.nanoModel);
    if (!model) throw new Error("请选择可用的 Grok 图片模型。");
    return model.endpoint;
  }
  if (isKlingImageRequest(request)) {
    const model = klingImageModelInfo(request.nanoModel);
    if (!model) throw new Error("请选择可用的 Kling 图片模型。");
    return model.endpoint;
  }
  if (request.provider === "image2") {
    return image2EndpointFor(request.nanoModel, hasImages);
  }

  const model = nanoEndpoints[request.nanoModel] || nanoEndpoints["nano-banana-2-fast"];
  if (hasImages) return model.edit;
  if (!model.text) throw new Error("该 Nano 模型只支持图生图/多图编辑，请先上传参考图。");
  return model.text;
}

function payloadFor(request, uploadedImages) {
  if (isCutoutRequest(request)) return cutoutPayloadFor(request, uploadedImages[0]);
  if (isGrokImageRequest(request)) return grokPayloadFor(request, uploadedImages);
  if (isKlingImageRequest(request)) return klingImagePayloadFor(request, uploadedImages);
  const hasImages = uploadedImages.length > 0;
  const isEditMulti = request.provider === "nanobanana" && request.nanoModel === "nano-banana-pro-edit-multi";
  const payload = {
    prompt: request.prompt,
    aspect_ratio: request.aspectRatio,
    output_format: "png",
    enable_sync_mode: false,
    enable_base64_output: false,
  };

  if (!isEditMulti) {
    payload.resolution = request.resolution;
  } else {
    payload.num_images = 2;
  }

  if (request.provider === "image2") {
    payload.quality = request.quality;
  }

  if (hasImages) {
    payload.images = uploadedImages;
  }

  return payload;
}

function outputUrlsFrom(body) {
  const outputs = body?.data?.outputs ?? body?.data?.output ?? body?.outputs ?? [];
  if (Array.isArray(outputs)) {
    return outputs
      .map((item) => {
        if (typeof item === "string") return item;
        if (typeof item?.url === "string") return item.url;
        return "";
      })
      .filter(Boolean);
  }
  if (typeof outputs === "string") return [outputs];
  return [];
}

async function sleep(ms) {
  await new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function pollPrediction(id, request) {
  let transientFailures = 0;
  for (let attempt = 0; attempt < 420; attempt += 1) {
    let body;
    try {
      body = await wavespeedFetch(`/predictions/${encodeURIComponent(id)}/result`, { method: "GET" }, request);
      transientFailures = 0;
    } catch (error) {
      if (!error?.retryable || transientFailures >= 5) throw error;
      transientFailures += 1;
      await sleep(Math.min(10_000, 2_000 * transientFailures));
      continue;
    }
    const status = String(body?.data?.status || "").toLowerCase();
    const error = body?.data?.error || body?.error;

    if (status === "completed" || status === "succeeded" || status === "success") {
      const urls = outputUrlsFrom(body);
      if (urls.length > 0) return urls;
      throw new Error("WaveSpeedAI 任务完成，但没有返回图片 URL。");
    }

    if (status === "failed" || status === "error" || error) {
      throw Object.assign(new Error(error || "WaveSpeedAI 任务生成失败。"), {
        predictionFailed: status === "failed" || status === "error",
      });
    }

    await sleep(2000);
  }

  throw new Error("WaveSpeedAI 任务超时，请稍后到平台任务记录中查看结果。");
}

async function submitOnePrediction(request, uploadedImages) {
  const endpoint = endpointFor(request, uploadedImages.length > 0);
  const body = await wavespeedFetch(
    `/${endpoint}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payloadFor(request, uploadedImages)),
    },
    request,
  );

  const predictionId = String(body?.data?.id || "");
  const immediate = outputUrlsFrom(body);
  if (immediate.length > 0) {
    if (predictionId) predictionRequests.set(predictionId, { provider: request.provider, nanoModel: request.nanoModel });
    return { id: predictionId || null, images: immediate, completed: true };
  }

  const id = body?.data?.id;
  if (!id) throw new Error("WaveSpeedAI 没有返回任务 ID。");
  predictionRequests.set(String(id), { provider: request.provider, nanoModel: request.nanoModel });
  return { id: String(id), completed: false };
}

async function handleGenerate(req, res) {
  try {
    const request = await readJsonBody(req);
    if (!request?.prompt?.trim()) {
      sendJson(res, 400, { message: "请先输入提示词。" });
      return;
    }
    normalizeRequestOptions(request);

    const images = Array.isArray(request.images) ? request.images : [];
    const uploadedImages = await uploadImagesInParallel(images, (image) => uploadImage(image, request));

    const count = Math.max(1, Math.min(8, Number(request.count) || 1));
    const batches = [];
    const submits = request.provider === "nanobanana" && request.nanoModel === "nano-banana-pro-edit-multi" || request.provider === "grok" || isKlingImageRequest(request) ? 1 : count;
    for (let index = 0; index < submits; index += 1) {
      batches.push(await submitOnePrediction(request, uploadedImages));
    }

    sendJson(res, 200, {
      images: batches.flatMap((batch) => (batch.images || []).map((url) => ({ url, source: "url" }))),
      predictionIds: batches.flatMap((batch) => (batch.id ? [batch.id] : [])),
    });
  } catch (error) {
    const status = Number(error?.statusCode || 502);
    const message = error instanceof Error ? error.message : "WaveSpeedAI proxy failed.";
    sendJson(res, status, { message });
  }
}

async function handlePredictionResult(req, res) {
  try {
    const match = req.url.match(/^\/wavespeed\/predictions\/([^/]+)\/result/);
    if (!match) {
      sendJson(res, 404, { message: "Prediction endpoint not found." });
      return;
    }
    const id = decodeURIComponent(match[1]);
    const storedRequest = predictionRequests.get(id);
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    const request = storedRequest || {
      provider: url.searchParams.get("provider") || undefined,
      nanoModel: url.searchParams.get("nanoModel") || undefined,
    };
    const body = await wavespeedFetch(`/predictions/${encodeURIComponent(id)}/result`, { method: "GET" }, request);
    sendJson(res, 200, body);
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 502), {
      message: error instanceof Error ? error.message : "WaveSpeedAI prediction lookup failed.",
    });
  }
}

function taskId() {
  return `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
}

function videoRemixOwnerMatches(project, owner) {
  return Boolean(project && (project.accountId ? project.accountId === owner.accountId : project.owner === owner.username));
}

function videoRemixMediaUrl(projectId, mediaId) {
  return `/workbench/video-remixes/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}`;
}

function publicVideoRemixResult(project) {
  const result = publicVideoRemixProject(project);
  if (result.sourceVideo?.mediaId) result.sourceVideo.previewUrl = videoRemixMediaUrl(project.id, result.sourceVideo.mediaId);
  if (Array.isArray(result.frames)) result.frames = result.frames.map((frame) => ({ ...frame, previewUrl: videoRemixMediaUrl(project.id, frame.mediaId) }));
  if (Array.isArray(result.productImages)) result.productImages = result.productImages.map((image) => ({ ...image, previewUrl: videoRemixMediaUrl(project.id, image.mediaId) }));
  if (Array.isArray(result.shots)) result.shots = result.shots.map((shot) => shot.sourceFrame?.mediaId
    ? { ...shot, sourceFrame: { ...shot.sourceFrame, previewUrl: videoRemixMediaUrl(project.id, shot.sourceFrame.mediaId) } }
    : shot);
  return result;
}

function videoRemixMediaDataUrl(project, media) {
  const absolutePath = mediaAbsolutePath(project.id, media.stagedPath, { root: videoRemixMediaRoot });
  const buffer = readFileSync(absolutePath);
  return `data:${media.mimeType || "image/jpeg"};base64,${buffer.toString("base64")}`;
}

function mediaExtension(mimeType, fileName = "") {
  const known = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov" };
  return known[mimeType] || extname(fileName) || ".bin";
}

function sourceFrameForShot(frames, shot) {
  const target = (Number(shot.startSeconds) + Number(shot.endSeconds)) / 2;
  return frames.reduce((closest, frame) => Math.abs(frame.timestampSeconds - target) < Math.abs(closest.timestampSeconds - target) ? frame : closest, frames[0]);
}

async function analyzeVideoRemixProject(projectId) {
  const project = videoRemixStore.get(projectId);
  if (!project?.sourceVideo) throw new Error("请先上传源视频。");
  videoRemixStore.patch(projectId, { status: "analyzing", error: "", analysisError: "" });
  try {
    const sourcePath = mediaAbsolutePath(project.id, project.sourceVideo.stagedPath, { root: videoRemixMediaRoot });
    const outputDir = mediaAbsolutePath(project.id, "frames", { root: videoRemixMediaRoot });
    const extracted = await extractAnalysisFrames(sourcePath, { outputDir, durationSeconds: project.sourceVideo.durationSeconds, maxFrames: 12, ffmpegPath });
    const frames = extracted.map((frame) => ({
      mediaId: frame.fileName.replace(/\.jpg$/i, ""),
      fileName: frame.fileName,
      mimeType: frame.mimeType,
      size: statSync(frame.absolutePath).size,
      stagedPath: `frames/${frame.fileName}`,
      timestampSeconds: frame.timestampSeconds,
    }));
    videoRemixStore.patch(projectId, { frames });
    const analysis = await analyzeVideoFrames({
      frames: await Promise.all(extracted.map(async (frame) => ({ timestampSeconds: frame.timestampSeconds, dataUrl: await frameDataUrl(frame.absolutePath) }))),
      durationSeconds: project.sourceVideo.durationSeconds,
      aspectRatio: project.aspectRatio,
    });
    const shots = analysis.shots.map((shot) => ({ ...shot, sourceFrame: sourceFrameForShot(frames, shot) }));
    const updated = videoRemixStore.patch(projectId, { title: analysis.title, overallScript: analysis.overallScript, shots, status: "script_review", analysisCompletedAt: new Date().toISOString(), error: "", analysisError: "" });
    return updated;
  } catch (error) {
    const message = error instanceof Error ? error.message : "视频分析失败，请重试。";
    videoRemixStore.patch(projectId, { status: "error", error: message, analysisError: message });
    throw error;
  }
}

function createVideoRemixProject(input, owner) {
  const ownerInfo = ownerIdentity(owner);
  if (!VIDEO_REMIX_ASPECT_RATIOS.includes(input?.aspectRatio)) throw Object.assign(new Error("请选择视频输出画面比例。"), { statusCode: 400 });
  const settings = normalizeVideoRemixSettings(input);
  const id = taskId();
  return videoRemixStore.create({
    id,
    owner: ownerInfo.username,
    accountId: ownerInfo.accountId,
    title: String(input?.title || "视频再生项目").trim().slice(0, 160),
    ...settings,
    status: "draft",
    sourceVideo: null,
    frames: [],
    productImages: [],
    overallScript: "",
    shots: [],
    scriptConfirmedAt: null,
    analysisCompletedAt: null,
    error: "",
  });
}

// A shot must be claimed in the same turn as creating its task. No await
// between this check and recording the new ID, including bulk generation.
function resumeRemixShot(project, shot, stage, owner) {
  if ([shot.imageStatus, shot.videoStatus].some(status => ["queued","running"].includes(status))) {
    throw Object.assign(new Error("该镜头仍在生成，请等待本次任务完成。"), {statusCode:409});
  }
  const previous = taskStore.get(shot[stage + "TaskId"]);
  if (!previous) return null;
  const slots = taskSlots(previous);
  if (previous.submissionUncertain || slots.some(slot => slot.state === "submitting")) {
    throw Object.assign(new Error("原任务尚未确认，请先核对上游记录。"), {statusCode:409});
  }
  const canQuery = slots.some(slot => slot.state === "query" && slot.id);
  if (previous.status !== "error" || (!canQuery && !previous.resumeAvailable)) return null;
  if (!canQuery || !ownsTask(previous, owner) || isVolcanoVideoTask(previous) ||
      previous.remixProjectId !== project.id || previous.remixShotId !== shot.id ||
      previous.remixStage !== (stage === "image" ? "storyboard" : "video")) {
    throw Object.assign(new Error("原任务与镜头不匹配，请核对任务记录。"), {statusCode:409});
  }
  const task = patchTaskAndUsage(previous.id, {status:"queued", resumeAvailable:false, retryable:false, error:""});
  videoRemixStore.patchShot(project.id, shot.id, {[stage+"Status"]:"queued", [stage+"Error"]:""});
  taskScheduler.enqueue(task);
  return task;
}

function queueVideoRemixStoryboardShot(project, shot, owner) {
  const resumed = resumeRemixShot(project, shot, "image", owner);
  if (resumed) return resumed;
  const references = [shot.sourceFrame, ...(project.productImages || [])].filter(Boolean).map((media) => ({
    id: media.mediaId,
    fileName: media.fileName,
    mimeType: media.mimeType,
    dataUrl: videoRemixMediaDataUrl(project, media),
  }));
  const request = imageRequestForShot(project, shot, references);
  const task = createWorkbenchTask({ ...request, ...remixTaskMetadata(project.id, shot.id, "storyboard") }, owner, { authorizedModule: "remix" });
  videoRemixStore.patchShot(project.id, shot.id, { imageStatus: "queued", imageTaskId: task.id, imageResultUrl: "", imageError: "", imageApprovedAt: null, videoStatus: "idle", videoTaskId: "", videoResultUrl: "", videoError: "" });
  taskScheduler.enqueue(task);
  return task;
}

function queueVideoRemixVideoShot(project, shot, owner) {
  const resumed = resumeRemixShot(project, shot, "video", owner);
  if (resumed) return resumed;
  const request = videoRequestForShot(project, shot);
  const task = createWorkbenchTask({ ...request, ...remixTaskMetadata(project.id, shot.id, "video") }, owner, { authorizedModule: "remix" });
  videoRemixStore.patchShot(project.id, shot.id, { videoStatus: "queued", videoTaskId: task.id, videoResultUrl: "", videoError: "" });
  taskScheduler.enqueue(task);
  return task;
}

function syncVideoRemixChildTask(taskId) {
  const task = taskStore.get(taskId);
  if (!task || !task.remixProjectId || !["done", "error"].includes(task.status)) return;
  syncRemixTaskResult({ projectStore: videoRemixStore, task });
}

function suiteTaskId(suiteId) {
  return `suite-${suiteId}`;
}

function suiteOwnerMatches(suite, owner) {
  return Boolean(suite && (suite.accountId ? suite.accountId === owner.accountId : suite.owner === owner.username));
}

function suiteStatusForItems(items) {
  if (items.every((item) => item.status === "done")) return "done";
  if (items.some((item) => item.status === "running")) return "running";
  if (items.some((item) => item.status === "done" || item.status === "error")) return "partial";
  return "queued";
}

function productSuitePromptValues(normalized) {
  const backgroundDescription = normalized.backgroundMode === "custom"
    ? "使用用户上传的统一背景图，保持原有灰黑纹理与低调高级质感，并让整套图背景一致。"
    : "使用浅灰偏白色无缝摄影棚背景。";
  return {
    productName: normalized.productName || "待识别商品",
    sellingPoints: normalized.sellingPoints || "突出商品真实材质、结构和卖点",
    gender: normalized.gender,
    bodyType: normalized.bodyType,
    ageRange: normalized.ageRange,
    hairStyle: normalized.hairStyle,
    hairColor: normalized.hairColor,
    skinTone: normalized.skinTone,
    modelAppearance: normalized.modelAppearance,
    modelProfile: productSuiteModelProfilePrompt(normalized),
    modelIdentity: "必须与正面图中的同一位成年模特保持一致，只改变视角，不更换人物。",
    backgroundDescription,
  };
}

function createProductSuiteTask(input, owner, { uploadStore = stagedUploadStore, reservedId } = {}) {
  if (!canUseModule(owner, "suite")) throw Object.assign(new Error("你没有商品套图的使用权限。"), { statusCode: 403 });
  const ownerInfo = ownerIdentity(owner);
  const modelReferenceImage = input?.modelReferenceImage || null;
  const normalized = normalizeProductSuiteInput({ ...input, ...(modelReferenceImage ? { hasModelReference: true } : {}) });
  const sourceImages = Array.isArray(input.images) ? input.images : [];
  const backgroundImages = Array.isArray(input.backgroundImages) ? input.backgroundImages : [];
  const errors = validateProductSuiteInput({ ...normalized, backgroundImages, modelReferenceImage }, sourceImages);
  if (errors.length) throw Object.assign(new Error(errors[0]), { statusCode: 400 });
  const defaultPrompts = buildProductSuitePrompts({ ...normalized, prompts: {} });
  const promptSelection = resolveProductSuitePromptSelection({
    store: productSuitePromptSetStore,
    input: { ...input, backgroundImages },
    defaultPrompts,
    values: productSuitePromptValues(normalized),
  });
  const prompts = promptSelection.prompts;
  const id = reservedId ?? taskId();
  const allImages = [...sourceImages, ...backgroundImages, ...(modelReferenceImage ? [modelReferenceImage] : [])];
  const uploadReferences = allImages.filter((image) => image?.stagedUploadId);
  const claimedByUploadId = new Map();
  if (uploadReferences.length) {
    for (const image of uploadReferences) {
      const claimed = claimStagedUploadReferences([image], { owner: ownerInfo.username, accountId: ownerInfo.accountId, taskId: id, store: uploadStore })[0];
      claimedByUploadId.set(image.stagedUploadId, claimed);
    }
  }
  const localImages = allImages.filter((image) => !image?.stagedUploadId);
  const locallyStaged = localImages.length ? stageImagesLocally(localImages, { taskId: id, root: stagedImagesRoot, maxBytes: maxImportedImageBytes }) : [];
  let localIndex = 0;
  const staged = allImages.map((image) => image?.stagedUploadId ? claimedByUploadId.get(image.stagedUploadId) : locallyStaged[localIndex++]);
  const { backgroundImages: _backgroundImages, ...suiteInput } = normalized;
  const backgroundIndex = sourceImages.length;
  const modelReferenceIndex = sourceImages.length + backgroundImages.length;
  const suite = productSuiteStore.create({
    id,
    owner: ownerInfo.username,
    accountId: ownerInfo.accountId,
    status: "queued",
    input: { ...suiteInput, promptSetId: promptSelection.promptSetId, promptSetName: promptSelection.promptSetName, promptSetRequiresCustomBackground: promptSelection.requiresCustomBackground, prompts },
    sourceImages: staged.slice(0, sourceImages.length),
    sourceImage: staged[0],
    backgroundImage: backgroundImages.length ? staged[backgroundIndex] || null : null,
    modelReferenceImage: modelReferenceImage ? staged[modelReferenceIndex] || null : null,
    modelReferenceAnalysis: null,
    modelReferenceAnalysisStatus: modelReferenceImage ? "queued" : "not-requested",
    modelReferenceAnalysisUsage: null,
    productImageUrl: "",
    items: PRODUCT_SUITE_SLOTS.map((slot) => ({ slot: slot.slot, label: slot.label, status: "queued", prompt: prompts[slot.slot], defaultPrompt: prompts[slot.slot], resultUrl: "", error: "" })),
  });
  const task = taskStore.create({ id: suiteTaskId(id), owner: ownerInfo.username, accountId: ownerInfo.accountId, kind: "suite", suiteId: id, status: "queued", results: [], error: "" });
  return { suite, task };
}

function publicSuiteResult(suite) {
  const result = publicProductSuite(suite);
  const cutoutUrl = suite.productImageUrl || cutoutResultUrlForSuite(suite.id, taskStore.list());
  result.recovery = { canRecoverBackground: canRecoverProductSuiteBackground(suite, cutoutUrl) };
  return result;
}

async function resolvePrediction(batch, request) {
  if (batch.images?.length) return batch.images;
  return pollPrediction(batch.id, request);
}

function imageDataUrlForModelReference(media) {
  if (typeof media?.dataUrl === "string" && /^(?:https?:\/\/|data:image\/)/i.test(media.dataUrl)) return media.dataUrl;
  const mcpRecord = media?.stagedUploadId ? mcpUploadStore.get(media.stagedUploadId) : null;
  const file = fileForStagedMedia(media, { root: mcpRecord ? mcpUploadsRoot : stagedImagesRoot });
  return `data:${file.mimeType};base64,${file.buffer.toString("base64")}`;
}

async function downloadImageBuffer(url) {
  const dataUrl = String(url || "");
  const match = dataUrl.match(/^data:[^;]+;base64,(.+)$/);
  if (match) return Buffer.from(match[1], "base64");
  if (!/^https?:\/\//i.test(dataUrl)) throw new Error("图片结果不是可读取的 URL。");
  const response = await fetch(dataUrl, { headers: { accept: "image/*" } });
  if (!response.ok) throw new Error(`无法读取图片结果（${response.status}）。`);
  return Buffer.from(await response.arrayBuffer());
}

async function analyzeSuiteModelReference(suite) {
  const currentSuite = productSuiteStore.get(suite.id);
  if (!currentSuite?.modelReferenceImage) return true;
  if (currentSuite.modelReferenceAnalysis) return true;
  productSuiteStore.patch(currentSuite.id, { modelReferenceAnalysisStatus: "running", error: "" });
  try {
    const imageUrl = imageDataUrlForModelReference(currentSuite.modelReferenceImage);
    const { analysis, usage } = await analyzeModelReferenceImage(imageUrl);
    const updatedSuite = productSuiteStore.get(currentSuite.id);
    const usesSystemPromptSet = !updatedSuite.input.promptSetId || updatedSuite.input.promptSetId === SYSTEM_PRODUCT_SUITE_PROMPT_SET_ID;
    const analyzedInput = { ...updatedSuite.input, hasModelReference: true, modelReferenceAnalysis: analysis, prompts: usesSystemPromptSet ? {} : updatedSuite.input.prompts };
    const analyzedPrompts = usesSystemPromptSet ? buildProductSuitePrompts(analyzedInput) : updatedSuite.input.prompts;
    const items = updatedSuite.items.map((item) => {
      if (!PRODUCT_SUITE_SLOTS.some((slot) => slot.slot === item.slot) || item.slot === "product-3d") return item;
      if (!usesSystemPromptSet) return item;
      const wasDefault = item.prompt === item.defaultPrompt;
      return { ...item, prompt: wasDefault ? analyzedPrompts[item.slot] : item.prompt, defaultPrompt: analyzedPrompts[item.slot] };
    });
    const prompts = Object.fromEntries(items.map((item) => [item.slot, item.prompt]));
    productSuiteStore.patch(currentSuite.id, {
      modelReferenceAnalysis: analysis,
      modelReferenceAnalysisStatus: "done",
      modelReferenceAnalysisUsage: usage,
      input: { ...analyzedInput, prompts },
      items,
      error: "",
    });
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "模特参考图分析失败。";
    productSuiteStore.patch(currentSuite.id, { modelReferenceAnalysisStatus: "error", error: message });
    for (const slot of ["model-front", "model-angle", "model-back"]) productSuiteStore.patchItem(currentSuite.id, slot, { status: "error", resultUrl: "", error: "模特分析失败，未使用默认人物文案。请重试该画面。" });
    console.error("[product-suite] model reference analysis failed", JSON.stringify({ suiteId: currentSuite.id, stage: "model-analysis", error: message }));
    return false;
  }
}

async function ensureSuiteModelReferenceUrl(suite) {
  const currentSuite = productSuiteStore.get(suite.id);
  if (!currentSuite?.modelReferenceImage) return "";
  if (currentSuite.modelReferenceUrl) return currentSuite.modelReferenceUrl;
  const request = { kind: "image", ...productSuiteImageModel(currentSuite.input.model) };
  const url = await uploadMedia(currentSuite.modelReferenceImage, "image", request);
  productSuiteStore.patch(currentSuite.id, { modelReferenceUrl: url });
  return url;
}

async function composeSuiteResult(slot, suite, rawUrl, backgroundUrl) {
  if (!backgroundUrl) return rawUrl;
  const cutoutRequest = {
    mode: "product-cutout",
    provider: "bria",
    nanoModel: "bria-extract-object",
    prompt: "提取生成画面中的服装或模特主体，输出透明背景，不改变主体外观。",
    backgroundMode: "transparent",
    images: [],
  };
  const cutoutTaskId = taskId();
  const cutoutTask = taskStore.create({
    id: cutoutTaskId,
    owner: suite.owner,
    accountId: suite.accountId,
    kind: "image",
    suiteId: suite.id,
    slot: `${slot.slot}-background-cutout`,
    status: "running",
    input: { ...cutoutRequest, images: [{ id: `${cutoutTaskId}-0`, fileName: `${slot.slot}-generated.png`, dataUrl: rawUrl, mimeType: "image/png" }] },
    results: [],
    error: "",
    predictionId: null,
    predictionIds: [],
  });
  recordUsageTask(cutoutTask);
  try {
    const cutout = await submitOnePrediction(cutoutRequest, [rawUrl]);
    if (cutout.id) {
      taskStore.patch(cutoutTaskId, { predictionId: cutout.id, predictionIds: [cutout.id] });
      recordUsageTask(taskStore.get(cutoutTaskId));
    }
    const [subjectUrl] = await resolvePrediction(cutout, cutoutRequest);
    const completed = taskStore.patch(cutoutTaskId, { status: "done", results: [{ url: subjectUrl }], error: "" });
    recordUsageTask(completed, true);

    const [backgroundBuffer, subjectBuffer] = await Promise.all([downloadImageBuffer(backgroundUrl), downloadImageBuffer(subjectUrl)]);
    const composed = await composeSubjectOnFixedBackground(backgroundBuffer, subjectBuffer);
    const uploadImageResult = await prepareComposedImageForUpload(composed);
    const uploadRequest = { kind: "image", ...productSuiteImageModel(suite.input.model) };
    return uploadMedia({ fileName: `${slot.slot}.${uploadImageResult.mimeType === "image/jpeg" ? "jpg" : "png"}`, mimeType: uploadImageResult.mimeType, dataUrl: imageBufferDataUrl(uploadImageResult.buffer, uploadImageResult.mimeType) }, "image", uploadRequest);
  } catch (error) {
    const failed = taskStore.patch(cutoutTaskId, { status: "error", error: error instanceof Error ? error.message : "主体抠图或背景合成失败。" });
    recordUsageTask(failed, true);
    throw error;
  }
}

async function runSuiteImage(slot, suite, productUrl, backgroundUrl, frontImageUrl = "", modelReferenceUrl = "", productReferenceUrls = []) {
  productSuiteStore.patchItem(suite.id, slot.slot, { status: "running", error: "" });
  const imageModel = productSuiteImageModel(suite.input.model);
  const suiteInput = {
    ...suite.input,
    hasModelReference: Boolean(suite.modelReferenceAnalysis || suite.modelReferenceImage || suite.input.hasModelReference),
    ...(suite.modelReferenceAnalysis ? { modelReferenceAnalysis: suite.modelReferenceAnalysis } : {}),
  };
  const request = {
    kind: "image",
    provider: imageModel.provider,
    nanoModel: imageModel.nanoModel,
    prompt: productSuiteGenerationPrompt(slot.slot, suiteInput, suite.items.find((item) => item.slot === slot.slot)?.prompt || ""),
    images: [],
    aspectRatio: "4:5",
    count: 1,
    resolution: "2k",
    quality: "high",
  };
  const childId = taskId();
  const referenceImages = productSuiteReferenceImages(slot.slot, productUrl, backgroundUrl, frontImageUrl, modelReferenceUrl, productReferenceUrls);
  const references = referenceImages.map(({ url }) => url);
  const child = taskStore.create({ id: childId, owner: suite.owner, accountId: suite.accountId, kind: "image", suiteId: suite.id, slot: slot.slot, status: "running", input: { ...request, images: referenceImages.map(({ url, fileName }, index) => ({ id: `${childId}-${index}`, fileName, dataUrl: url, mimeType: "image/png" })) }, results: [], error: "", predictionId: null, predictionIds: [] });
  recordUsageTask(child);
  try {
    const batch = await submitOnePrediction(request, references);
    if (batch.id) {
      taskStore.patch(childId, { predictionId: batch.id, predictionIds: [batch.id] });
      recordUsageTask(taskStore.get(childId));
    }
    const urls = await resolvePrediction(batch, request);
    const done = taskStore.patch(childId, { status: "done", results: urls.map((url) => ({ url })), error: "" });
    recordUsageTask(done, true);
  } catch (error) {
    const failed = taskStore.patch(childId, { status: "error", error: error instanceof Error ? error.message : "生成失败。" });
    recordUsageTask(failed, true);
    productSuiteStore.patchItem(suite.id, slot.slot, { status: "error", error: failed.error });
    console.error("[product-suite] image generation failed", JSON.stringify({ suiteId: suite.id, slot: slot.slot, stage: "image-generation", error: failed.error }));
    return "";
  }

  const rawUrl = productSuiteStore.get(suite.id)?.items.find((item) => item.slot === slot.slot)?.resultUrl || "";
  const rawResult = taskStore.get(childId)?.results?.[0]?.url || rawUrl;
  try {
    const resultUrl = rawResult ? await composeSuiteResult(slot, suite, rawResult, backgroundUrl) : "";
    productSuiteStore.patchItem(suite.id, slot.slot, { status: resultUrl ? "done" : "error", resultUrl, error: resultUrl ? "" : "生成没有返回图片结果。" });
    return resultUrl;
  } catch (error) {
    const message = error instanceof Error ? error.message : "主体抠图或背景合成失败。";
    productSuiteStore.patchItem(suite.id, slot.slot, { status: "error", resultUrl: "", error: message });
    console.error("[product-suite] background composition failed", JSON.stringify({ suiteId: suite.id, slot: slot.slot, stage: "background-composition", error: message }));
    return "";
  }
}

async function executeProductSuiteTask(queuedTask) {
  const suiteTask = taskStore.get(queuedTask.id);
  const suite = suiteTask ? productSuiteStore.get(suiteTask.suiteId) : null;
  if (!suiteTask || suiteTask.status !== "queued") return;
  if (!suite || suite.status === "done") {
    taskStore.patch(suiteTask.id, suite ? { status: "done", error: "" } : { status: "error", error: "套图已删除。" });
    return;
  }
  let stage = "model-analysis";
  try {
    taskStore.patch(suiteTask.id, { status: "running" });
    productSuiteStore.patch(suite.id, { status: "running" });

    const modelAnalysisReady = await analyzeSuiteModelReference(suite);
    const currentBeforeProductReferences = productSuiteStore.get(suite.id) || suite;
    const sourceImages = Array.isArray(currentBeforeProductReferences.sourceImages)
      ? currentBeforeProductReferences.sourceImages.filter(Boolean)
      : [currentBeforeProductReferences.sourceImage].filter(Boolean);
    let productReferenceUrls = Array.isArray(currentBeforeProductReferences.productReferenceUrls)
      ? currentBeforeProductReferences.productReferenceUrls.filter((url) => typeof url === "string" && url)
      : [];
    let productUrl = currentBeforeProductReferences.productImageUrl || "";
    if (productReferenceUrls.length === 0 && sourceImages.length > 0) {
      stage = "product-reference-upload";
      productReferenceUrls = await uploadImagesInParallel(sourceImages, (image) => uploadMedia(image, "image", { kind: "image", ...productSuiteImageModel(currentBeforeProductReferences.input.model) }));
      productSuiteStore.patch(suite.id, { productReferenceUrls });
      if (productUrl) {
        productSuiteStore.patch(suite.id, { sourceImages: null, sourceImage: null });
        cleanupStagedMediaReferences(sourceImages);
      }
    }
    stage = "cutout";
    if (!productUrl) {
      const cutoutSourceUrl = productReferenceUrls[0];
      if (!cutoutSourceUrl) throw new Error("商品参考图上传失败，请重试。");
      const cutoutRequest = { mode: "product-cutout", provider: "bria", nanoModel: "bria-extract-object", prompt: "main product", backgroundMode: "transparent", images: [{ url: cutoutSourceUrl, fileName: "product-reference-1.png", mimeType: "image/png" }] };
      const cutoutTaskId = taskId();
      const cutoutTask = taskStore.create({ id: cutoutTaskId, owner: suite.owner, accountId: suite.accountId, kind: "image", suiteId: suite.id, slot: "cutout", status: "running", input: cutoutRequest, results: [], error: "", predictionId: null, predictionIds: [] });
      recordUsageTask(cutoutTask);
      try {
        const cutout = await submitOnePrediction(cutoutRequest, [cutoutSourceUrl]);
        if (cutout.id) {
          taskStore.patch(cutoutTaskId, { predictionId: cutout.id, predictionIds: [cutout.id] });
          recordUsageTask(taskStore.get(cutoutTaskId));
        }
        [productUrl] = await resolvePrediction(cutout, cutoutRequest);
        const completedCutout = taskStore.patch(cutoutTaskId, { status: "done", results: [{ url: productUrl }], error: "" });
        recordUsageTask(completedCutout, true);
        productSuiteStore.patch(suite.id, { productImageUrl: productUrl, sourceImages: null, sourceImage: null });
        cleanupStagedMediaReferences(sourceImages);
      } catch (error) {
        const failedCutout = taskStore.patch(cutoutTaskId, { status: "error", error: error instanceof Error ? error.message : "抠图失败。" });
        recordUsageTask(failedCutout, true);
        console.error("[product-suite] cutout failed", JSON.stringify({ suiteId: suite.id, stage: "cutout", error: failedCutout.error }));
        throw error;
      }
    }
    stage = "background-upload";
    let backgroundUrl = suite.input.backgroundMode === "custom" ? suite.backgroundUrl || "" : "";
    if (!backgroundUrl && suite.input.backgroundMode === "custom" && suite.backgroundImage) {
      backgroundUrl = await uploadMedia(suite.backgroundImage, "image", productSuiteImageModel(suite.input.model));
      productSuiteStore.patch(suite.id, { productImageUrl: productUrl, backgroundUrl, backgroundImage: null });
      cleanupStagedMediaReferences([suite.backgroundImage]);
    }
    if (suite.input.backgroundMode === "custom" && !backgroundUrl) throw new Error("自定义背景已失效，请重新上传背景图。");
    productSuiteStore.patch(suite.id, { productImageUrl: productUrl, backgroundUrl });

    stage = "model-reference-upload";
    let modelReferenceUrl = "";
    const latestBeforeImages = productSuiteStore.get(suite.id);
    const hasPendingModelImages = latestBeforeImages?.items?.some((item) => PRODUCT_SUITE_SLOTS.some((slot) => slot.slot === item.slot) && item.slot !== "product-3d" && item.status !== "done");
    if (modelAnalysisReady && hasPendingModelImages && latestBeforeImages?.modelReferenceImage) {
      modelReferenceUrl = await ensureSuiteModelReferenceUrl(latestBeforeImages);
    }

    stage = "image-generation";
    const currentSuite = productSuiteStore.get(suite.id);
    const plan = productSuiteGenerationPlan(currentSuite.items, queuedTask.suiteRetrySlot || "");
    const runItem = (item, frontImageUrl = "") => runSuiteImage(PRODUCT_SUITE_SLOTS.find((slot) => slot.slot === item.slot), productSuiteStore.get(suite.id), productUrl, backgroundUrl, frontImageUrl, modelReferenceUrl, productReferenceUrls);
    await Promise.all(plan.independent.map((item) => runItem(item)));

    let frontImageUrl = productSuiteStore.get(suite.id)?.items.find((item) => item.slot === "model-front")?.resultUrl || "";
    if (plan.front && modelAnalysisReady) frontImageUrl = await runItem(plan.front);

    if (plan.identityDependent.length > 0) {
      if (!modelAnalysisReady) {
        for (const item of plan.identityDependent) productSuiteStore.patchItem(suite.id, item.slot, { status: "error", error: "模特分析失败，未使用默认人物文案。请先重试正面图。" });
      } else if (!frontImageUrl) {
        const dependencyError = "正面模特图生成失败，侧面和背面暂不生成。请先重试正面图。";
        for (const item of plan.identityDependent) productSuiteStore.patchItem(suite.id, item.slot, { status: "error", error: dependencyError });
      } else {
        await Promise.all(plan.identityDependent.map((item) => runItem(item, frontImageUrl)));
      }
    }
    const finished = productSuiteStore.get(suite.id);
    const activeSlots = new Set(PRODUCT_SUITE_SLOTS.map(({ slot }) => slot));
    const status = suiteStatusForItems(finished.items.filter((item) => activeSlots.has(item.slot)));
    productSuiteStore.patch(suite.id, {
      status,
      ...(status === "done" ? { productReferenceUrls: [] } : {}),
      ...(status === "done" && finished.modelReferenceImage ? { modelReferenceImage: null, modelReferenceUrl: "" } : {}),
    });
    if (status === "done" && finished.modelReferenceImage) cleanupStagedMediaReferences([finished.modelReferenceImage]);
    taskStore.patch(suiteTask.id, { status: status === "done" ? "done" : "error", error: status === "partial" ? "部分图片生成失败，请重试失败画面。" : "" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "商品套图生成失败。";
    console.error("[product-suite] task failed", JSON.stringify({ suiteId: suite.id, stage, error: message }));
    productSuiteStore.failQueuedItems(suite.id, message);
    productSuiteStore.patch(suite.id, { status: "error", error: message });
    taskStore.patch(suiteTask.id, { status: "error", error: message });
  }
}

function recordUsageTask(task, queueBilling = false) {
  if (!task) return;
  usageLedger.upsertTask(task);
  if (queueBilling) usageSynchronizer.enqueue();
}

function persistTask(operation, queueBilling = false) {
  const save = () => {
    const task = operation();
    recordUsageTask(task, queueBilling);
    return task;
  };
  if (!database) return save();
  try { return database.transaction(save); }
  catch (error) { usageLedger.state = usageLedger.loadDatabase(); throw error; }
}

function patchTaskAndUsage(id, changes, queueBilling = false) {
  if (changes.status === "cancelled") changes = { ...changes, resumeAvailable:false };
  const task = persistTask(() => taskStore.patch(id, changes), queueBilling);
  if (task && ["done", "error"].includes(task.status)) syncVideoRemixChildTask(id);
  return task;
}

function ownerIdentity(owner) {
  const username = String(typeof owner === "string" ? owner : owner?.username || "").trim();
  const users = usersStore().users;
  const user = users.find((item) => item.username === username);
  return {
    username,
    accountId: String(typeof owner === "object" && owner?.accountId || user?.accountId || accountIdForUsername(users, username)),
  };
}

const mcpImageModels = [
  { id: "nano-banana-2-fast", provider: "nanobanana", mode: "text-to-image,image-to-image" },
  { id: "nano-banana-2", provider: "nanobanana", mode: "text-to-image,image-to-image" },
  { id: "nano-banana-pro", provider: "nanobanana", mode: "text-to-image,image-to-image" },
  { id: "nano-banana-pro-edit-multi", provider: "nanobanana", mode: "multi-image-edit" },
  { id: "image2", provider: "image2", mode: "text-to-image,image-to-image" },
  { id: "grok-2-image", provider: "grok", mode: "text-to-image" },
  { id: "grok-imagine-image-edit", provider: "grok", mode: "image-to-image" },
  { id: "grok-imagine-image-quality", provider: "grok", mode: "text-to-image" },
  { id: "kling-image-v3-edit", provider: "kling", mode: "image-to-image" },
  { id: "kling-image-o3-edit", provider: "kling", mode: "multi-image-edit" },
  { id: "kling-image-o1", provider: "kling", mode: "image-to-image" },
];

function mcpPublicBaseUrl() {
  return String(process.env.WORKBENCH_PUBLIC_URL || "https://nxtnumber.com").replace(/\/$/, "");
}

function mcpCapabilities() {
  return {
    account: { username: mcpConfig.username, account_id: mcpConfig.accountId },
    limits: { image_max_bytes: MCP_MAX_IMAGE_BYTES - 1, image_limit_label: "小于10MB", video_max_bytes: Number(process.env.WORKBENCH_MAX_VIDEO_UPLOAD_BYTES || 100 * 1024 * 1024) },
    image_models: mcpImageModels,
    video_models: clientVideoModels(),
    cutout: { model: "bria-extract-object", backgrounds: ["transparent", "white"] },
    product_suite: { models: PRODUCT_SUITE_MODELS.map(({ id, label, provider, nanoModel }) => ({ id, label, provider, nano_model: nanoModel })), slots: PRODUCT_SUITE_SLOTS.map(({ slot, label, fileName }) => ({ slot, label, file_name: fileName })), max_product_images: PRODUCT_SUITE_MAX_PRODUCT_IMAGES, aspect_ratio: "4:5", resolution: "2k", model_reference_analysis: { model: "openai/gpt-5.6-sol", selectable_options_locked: true }, hair_colors: ["natural", "black", "dark-brown", "light-brown", "blonde", "copper-red", "silver-gray"] },
  };
}

function mcpResolveMediaRef(ref, { mediaKind, owner }) {
  if (typeof ref?.url === "string" && /^https:\/\//i.test(ref.url)) {
    return { dataUrl: ref.url, url: ref.url, fileName: mediaKind === "video" ? "reference.mp4" : "reference.png", mimeType: mediaKind === "video" ? "video/mp4" : "image/png" };
  }
  const uploadId = String(ref?.media_id || "");
  const record = uploadId ? mcpUploadStore.get(uploadId) : null;
  return mediaFromUpload(record, owner);
}

function mcpTaskOrNotFound(id, owner) {
  const task = taskStore.get(id);
  if (!task || !ownsTask(task, owner) || !canUseModule(owner, moduleForTask(task))) throw Object.assign(new Error("任务不存在。"), { statusCode: 404 });
  return task;
}

function mcpSuiteOrNotFound(id, owner) {
  const suite = productSuiteStore.get(id);
  if (!suite || !suiteOwnerMatches(suite, owner) || !canUseModule(owner, "suite")) throw Object.assign(new Error("商品套图任务不存在。"), { statusCode: 404 });
  return suite;
}

function mcpDownloadUrl(owner, kind, id) {
  const token = issueDownloadToken(mcpConfig.token, { accountId: owner.accountId, kind, id });
  return `${mcpPublicBaseUrl()}/mcp/downloads/${kind}/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`;
}

function createMcpOperationsFor(owner) {
  return createMcpOperations({
    owner,
    idempotency: mcpIdempotencyStore,
    capabilities: mcpCapabilities,
    resolveMediaRef: mcpResolveMediaRef,
    createUploadTicket: ({ owner: uploadOwner, ...input }) => {
      const ticket = createUploadTicket({ store: mcpUploadStore, owner: uploadOwner, fileName: input.file_name, mimeType: input.mime_type, size: input.size, mediaKind: input.media_kind });
      return { ...ticket, upload_url: `${mcpPublicBaseUrl()}${ticket.upload_url}` };
    },
    getUpload: ({ uploadId, owner: uploadOwner }) => {
      const record = mcpUploadStore.get(uploadId);
      const result = publicUpload(record, uploadOwner);
      if (!result) throw Object.assign(new Error("上传记录不存在。"), { statusCode: 404 });
      return result;
    },
    createTask: (input, taskOwner, reservedId) => createWorkbenchTask(input, taskOwner, { uploadStore: mcpUploadStore, reservedId }),
    enqueue: (task) => taskScheduler.enqueue(task),
    publicTask,
    publicSuite: publicSuiteResult,
    listTasks: ({ owner: taskOwner, kind, status, limit = 100 }) => ({
      tasks: taskStore.list()
        .filter((task) => !task.suiteId && task.kind !== "suite" && ownsTask(task, taskOwner) && canUseModule(taskOwner, moduleForTask(task)))
        .filter((task) => !kind || task.kind === kind)
        .filter((task) => !status || task.status === status)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
        .slice(0, Math.max(1, Math.min(100, Number(limit) || 100)))
        .map(publicTask),
    }),
    getTask: ({ taskId, owner: taskOwner }) => publicTask(mcpTaskOrNotFound(taskId, taskOwner)),
    listProductSuites: ({ owner: suiteOwner }) => ({ suites: canUseModule(suiteOwner, "suite") ? productSuiteStore.forOwner(suiteOwner).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map(publicSuiteResult) : [] }),
    getProductSuite: ({ suiteId, owner: suiteOwner }) => publicSuiteResult(mcpSuiteOrNotFound(suiteId, suiteOwner)),
    getTaskDownload: ({ taskId, owner: taskOwner }) => {
      const task = mcpTaskOrNotFound(taskId, taskOwner);
      return { task_id: task.id, download_url: mcpDownloadUrl(taskOwner, "task", task.id), expires_in_seconds: 900, urls: (task.results || []).map((result) => result.url).filter(Boolean) };
    },
    getProductSuiteDownload: ({ suiteId, owner: suiteOwner }) => {
      const suite = mcpSuiteOrNotFound(suiteId, suiteOwner);
      return { suite_id: suite.id, download_url: mcpDownloadUrl(suiteOwner, "suite", suite.id), expires_in_seconds: 900 };
    },
    createProductSuite: (input, suiteOwner, reservedId) => createProductSuiteTask(input, suiteOwner, { uploadStore: mcpUploadStore, reservedId }),
    retryTask: ({ taskId: targetTaskId, owner: taskOwner, reservedId }) => {
      const task = mcpTaskOrNotFound(targetTaskId, taskOwner);
      return retryWorkbenchTask(task, taskOwner, reservedId);
    },
    cancelTask: ({ taskId, owner: taskOwner }) => {
      const task = mcpTaskOrNotFound(taskId, taskOwner);
      return cancelOrdinary(task, patchTaskAndUsage);
    },
    retryProductSuiteSlot: ({ suiteId, slot, owner: suiteOwner, reservedId }) => {
      const suite = mcpSuiteOrNotFound(suiteId, suiteOwner);
      if (!PRODUCT_SUITE_SLOTS.some((item) => item.slot === slot)) throw Object.assign(new Error("无效的商品套图画面。"), { statusCode: 400 });
      if (suiteBusy(suiteId)) throw Object.assign(new Error("该套图已有任务在运行，请稍后再试。"), {statusCode:409});
      const retrySlots = slot === "model-front" ? ["model-front", "model-angle", "model-back"] : [slot];
      for (const retrySlot of retrySlots) productSuiteStore.patchItem(suiteId, retrySlot, { status: "queued", resultUrl: "", error: "" });
      if (slot === "model-front" && suite.modelReferenceImage) {
        productSuiteStore.patch(suiteId, { modelReferenceAnalysis: null, modelReferenceAnalysisStatus: "queued", modelReferenceAnalysisUsage: null, input: { ...suite.input, modelReferenceAnalysis: null } });
      }
      const task = taskStore.create({ id: reservedId ?? taskId(), owner: suiteOwner.username, accountId: suiteOwner.accountId, kind: "suite", suiteId, suiteRetrySlot: slot, status: "queued", results: [], error: "" });
      productSuiteStore.patch(suiteId, { status: "queued" });
      taskScheduler.enqueue(task);
      return { suite: productSuiteStore.get(suiteId), task };
    },
  });
}

function createTaskAndUsage(input) {
  const owner = ownerIdentity(input.owner);
  return persistTask(() => taskStore.create({ ...input, owner: owner.username, accountId: owner.accountId }));
}

function publicMediaUrl(media) {
  return typeof media?.dataUrl === "string" && /^https?:\/\//i.test(media.dataUrl) ? media.dataUrl : typeof media?.url === "string" ? media.url : "";
}

function mediaSizeLimit(mediaType) {
  return mediaType === "video" ? Number(process.env.WORKBENCH_MAX_VIDEO_UPLOAD_BYTES || 100 * 1024 * 1024) : maxImportedImageBytes;
}

async function uploadMedia(media, mediaType, request = {}) {
  const url = publicMediaUrl(media);
  if (url) return url;
  const mcpRecord = media?.stagedUploadId ? mcpUploadStore.get(media.stagedUploadId) : null;
  const file = media?.stagedPath
    ? fileForStagedMedia(media, { root: mcpRecord ? mcpUploadsRoot : stagedImagesRoot })
    : dataUrlToFile(media);
  if (mediaType === "video" && !["video/mp4", "video/webm", "video/quicktime"].includes(file.mimeType)) throw new Error("动作参考视频仅支持 MP4、WebM 或 MOV 文件。");
  if (mediaType === "image" && !file.mimeType.startsWith("image/")) throw new Error("请上传图片文件。");
  if (file.buffer.length > mediaSizeLimit(mediaType)) throw Object.assign(new Error(mediaType === "video" ? "视频文件太大，请压缩后再试。" : "图片太大，请压缩后再试。"), { statusCode: 413 });
  if (mediaType === "image") validateWaveSpeedImageSize(file.buffer.length);
  const form = new FormData();
  form.append("file", new Blob([file.buffer], { type: file.mimeType }), file.fileName);
  const body = await wavespeedFetch("/media/upload/binary", { method: "POST", body: form }, request);
  const uploadUrl = body?.data?.download_url;
  if (!uploadUrl) throw new Error("WaveSpeedAI 上传成功，但没有返回 download_url。");
  return uploadUrl;
}

function cleanupStagedMediaReferences(mediaItems = []) {
  const local = [];
  const mcp = [];
  for (const media of mediaItems.filter(Boolean)) {
    if (!media?.stagedPath) continue;
    if (media.stagedUploadId && mcpUploadStore.get(media.stagedUploadId)) mcp.push(media);
    else local.push(media);
  }
  if (local.length) {
    cleanupStagedImageFiles(local, { root: stagedImagesRoot });
    for (const media of local) if (media.stagedUploadId) stagedUploadStore.remove(media.stagedUploadId);
  }
  if (mcp.length) {
    cleanupStagedImageFiles(mcp, { root: mcpUploadsRoot });
    for (const media of mcp) mcpUploadStore.remove(media.stagedUploadId);
  }
}

async function prepareVideoTaskMedia(task, request) {
  const imageInputs = Array.isArray(request.referenceImages) ? request.referenceImages : [];
  const uploadedImages = await uploadImagesInParallel(imageInputs, (image) => uploadMedia(image, "image", request));
  const motionInput = request.motionVideo;
  const motionUrl = motionInput ? await uploadMedia(motionInput, "video", request) : "";
  const prepared = {
    ...request,
    referenceImages: uploadedImages.map((url) => ({ url })),
    ...(motionInput ? { motionVideo: { url: motionUrl } } : {}),
  };
  if (imageInputs.some((image) => image?.stagedPath) || motionInput?.stagedPath) {
    patchTaskAndUsage(task.id, { input: prepared });
    cleanupStagedMediaReferences([...imageInputs, motionInput]);
  }
  return prepared;
}

async function prepareOrdinaryTask(task) {
  const request = task.input;
  if (task.kind === "video") return {request:await prepareVideoTaskMedia(task, request)};
  const imageInputs = Array.isArray(request.images) ? request.images : [];
  const images = await uploadImagesInParallel(imageInputs, image => uploadMedia(image, "image", request));
  if (imageInputs.some(image => image?.stagedPath)) {
    request.images = imageInputs.map(({stagedPath, stagedUploadId, ...metadata}, index) => ({...metadata, dataUrl:images[index]}));
    patchTaskAndUsage(task.id, {input:request});
    cleanupStagedMediaReferences(imageInputs);
  }
  return {request, images};
}

async function submitOrdinaryPrediction({request, images}) {
  if (images) return submitOnePrediction(request, images);
  const model = videoModelInfo(request.modelId);
  const body = await wavespeedFetch(`/${model.endpoint}`, {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(videoPayloadFor(request)),
  }, request);
  const [id] = predictionIdsFromResponse(body);
  if (id) predictionRequests.set(id, {provider:request.provider, nanoModel:request.nanoModel});
  return {id, images:outputUrlsFrom(body)};
}

async function executeWorkbenchTask(queuedTask) {
  if (queuedTask?.kind === "suite") return executeProductSuiteTask(queuedTask);
  const task = taskStore.get(queuedTask.id);
  if (!task || task.status === "cancelled" || task.status === "done") return;
  if (isVolcanoVideoTask(task)) return executeVolcanoVideoTask(task);
  return runOrdinaryTask(task, {
    read:id => taskStore.get(id), patch:patchTaskAndUsage, prepare:prepareOrdinaryTask,
    submit:submitOrdinaryPrediction, poll:pollPrediction,
  });
}

async function executeVolcanoVideoTask(task) {
  try {
    return await runVolcanoVideoTask({
      task,
      client: volcanoVideoClient(task),
      findExistingSubmission: isCmeVolcanoCredential(task.volcanoCredential) ? async (pending, client) => {
        const { items } = await client.recentTasks();
        const current = taskStore.get(pending.id);
        if (!current || current.submissionTag !== pending.submissionTag || current.providerTaskId || current.reviewClosedAt) return null;
        volcanoKeyForTask(current);
        return matchingSubmission(current, items, taskStore.list());
      } : undefined,
      payloadFor: (input, identifier, firstFrame, images, references) => volcanoVideoPayloadFor(input, identifier, firstFrame, images, references, volcanoModelsForCredential(task.volcanoCredential)),
      getTask: (id) => taskStore.get(id),
      patchTask: (id, changes) => patchTaskAndUsage(id, changes, ["done", "error"].includes(changes.status)),
      storeResult: storeVolcanoVideoResult,
      safetyIdentifier: task.submissionTag || createHash("sha256").update(String(task.accountId || task.owner || task.id)).digest("hex"),
      loadFirstFrameDataUrl: (image, slot) => {
        if (!image?.stagedPath) return "";
        const baseUrl = process.env.WORKBENCH_PUBLIC_BASE_URL;
        if (isCmeVolcanoCredential(task.volcanoCredential) && baseUrl && task.submissionTag) {
          const file = safeStagedPath(image.stagedPath, stagedImagesRoot);
          if (!existsSync(file) || statSync(file).size !== Number(image.size)) throw new Error("原图已过期或不完整，请重新上传。");
          return createSignedVideoImageUrl(task, slot, { baseUrl, secret: sessionSecret() });
        }
        const staged = fileForStagedMedia(image, { root: stagedImagesRoot });
        return imageBufferDataUrl(staged.buffer, staged.mimeType);
      },
      resolveReferenceUrl: (reference, videoTask) => {
        if (reference?.url) return reference.url;
        const asset = assetLibrary.get(reference?.assetId, { accountId: videoTask.accountId, role: "admin" });
        const actor = { accountId: videoTask.accountId, username: videoTask.owner, role: "user" };
        if (!canViewAsset(asset, actor)) throw new Error("参考素材不存在、已删除或当前用户无权访问。");
        if ((reference.type === "image" && asset.kind !== "image") || (reference.type === "video" && asset.kind !== "video")) throw new Error("参考素材类型与文件不一致。");
        if (reference.type === "video" && !["video/mp4", "video/quicktime"].includes(asset.mimeType)) throw new Error("视频参考仅支持 MP4 或 MOV 文件。");
        return createSignedAssetUrl(asset.id, { baseUrl: process.env.WORKBENCH_PUBLIC_BASE_URL, secret: sessionSecret() });
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "火山官方视频任务执行失败。";
    const latest = taskStore.get(task.id);
    const hasProviderTaskId = Boolean(latest?.providerTaskId);
    const submissionUncertain = !hasProviderTaskId && Boolean(latest?.submissionStartedAt);
    console.error("[volcano-video] task failed", JSON.stringify({ taskId: task.id, error: message }));
    return patchTaskAndUsage(task.id, {
      status: "error",
      error: message,
      submissionUncertain,
      resumeAvailable: hasProviderTaskId,
      retryable: !submissionUncertain && !hasProviderTaskId,
      ...(submissionUncertain ? { warning: "提交状态未能保存，不能直接重试，以免重复计费。" } : {}),
    }, true);
  }
}

async function handleUploadMedia(req, res) {
  try {
    const body = await readJsonBody(req);
    const mediaType = body?.mediaType === "video" ? "video" : "image";
    const request = body?.request && typeof body.request === "object" ? body.request : body?.modelId ? { kind: "video", modelId: body.modelId } : {};
    sendJson(res, 200, { url: await uploadMedia(body?.media, mediaType, request) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "媒体上传失败。" });
  }
}

async function handleStageImage(req, res, owner) {
  const uploadId = taskId();
  try {
    const body = await readJsonBody(req);
    const module = body?.module;
    const moduleLabels = { image: "图片创作", print: "印花提取", "official-video": "火山视频" };
    if (!Object.hasOwn(moduleLabels, module) || !canUseModule(owner, module)) {
      sendJson(res, 403, { message: `你没有${moduleLabels[module] || "当前模块"}的上传权限。` });
      return;
    }
    const staged = stageImagesLocally([body?.media], {
      taskId: uploadId,
      root: stagedImagesRoot,
      maxBytes: maxImportedImageBytes,
    })[0];
    sendJson(res, 201, registerStagedImage(owner, uploadId, staged));
  } catch (error) {
    cleanupStagedImages(uploadId, { root: stagedImagesRoot });
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "图片暂存失败。" });
  }
}

function registerStagedImage(owner, uploadId, staged) {
  const image = { ...staged, stagedUploadId: uploadId };
  stagedUploadStore.create({ id: uploadId, owner: owner.username, accountId: owner.accountId, image, claimedBy: null, consumedAt: null });
  const { id, fileName, mimeType, size, stagedUploadId } = image;
  return { media: { id, fileName, mimeType, size, stagedUploadId } };
}

function videoRemixProjectOrNotFound(id, owner) {
  const project = videoRemixStore.get(id);
  if (!project || !videoRemixOwnerMatches(project, owner)) return null;
  return project;
}

function decodeHeaderFileName(value, fallback) {
  try {
    return decodeURIComponent(String(value || fallback)).replace(/[\\/]/g, "-").slice(0, 160) || fallback;
  } catch {
    return fallback;
  }
}

async function handleVideoRemixCreate(req, res, owner) {
  try {
    const body = await readJsonBody(req);
    const project = createVideoRemixProject(body, owner);
    sendJson(res, 201, { project: publicVideoRemixResult(project) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "无法创建视频再生项目。" });
  }
}

function handleVideoRemixList(res, owner) {
  sendJson(res, 200, { projects: videoRemixStore.forOwner(owner).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map(publicVideoRemixResult) });
}

function handleVideoRemixGet(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/video-remixes\/([^/?]+)$/)?.[1] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  if (!project) return sendJson(res, 404, { message: "视频再生项目不存在。" });
  sendJson(res, 200, { project: publicVideoRemixResult(project) });
}

async function handleVideoRemixSourceUpload(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/video-remixes\/([^/]+)\/source-video/)?.[1] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  if (!project) return sendJson(res, 404, { message: "视频再生项目不存在。" });
  if (project.sourceVideo) return sendJson(res, 409, { message: "该项目已经上传源视频，如需更换请重新创建项目。" });
  let media;
  try {
    const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    media = await receiveVideoUpload(req, {
      root: videoRemixMediaRoot,
      projectId: id,
      fileName: decodeHeaderFileName(req.headers["x-file-name"], "source-video.mp4"),
      mimeType: contentType,
      size: Number(req.headers["content-length"] || 0) || undefined,
    });
    const absolutePath = mediaAbsolutePath(id, media.stagedPath, { root: videoRemixMediaRoot });
    const metadata = await probeVideo(absolutePath, { ffprobePath: ffprobePackage.path });
    const sourceVideo = { ...media, mediaId: "source-video", ...metadata };
    const updated = videoRemixStore.patch(id, { sourceVideo, status: "uploaded", error: "" });
    sendJson(res, 201, { project: publicVideoRemixResult(updated) });
  } catch (error) {
    if (media?.stagedPath) {
      try { unlinkSync(mediaAbsolutePath(id, media.stagedPath, { root: videoRemixMediaRoot })); } catch { /* best effort cleanup */ }
    }
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "视频上传失败。" });
  }
}

async function handleVideoRemixProductImage(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/video-remixes\/([^/]+)\/product-images/)?.[1] || "");
  const uploadId = taskId();
  let pendingCopy;
  let directImage = null;
  try {
    const body = await readJsonBody(req);
    const project = videoRemixProjectOrNotFound(id, owner);
    if (!project) return sendJson(res, 404, { message: "视频再生项目不存在。" });
    const stagedUploadId = body?.media ? "" : String(body?.stagedUploadId || "");
    const record = stagedUploadId ? stagedUploadStore.get(stagedUploadId) : null;
    if (body?.media) {
      directImage = stageImagesLocally([body.media], { taskId: uploadId, root: stagedImagesRoot, maxBytes: maxImportedImageBytes })[0];
    } else if (!record || record.owner !== owner.username || record.accountId !== owner.accountId || record.claimedBy || !record.image?.stagedPath) {
      throw Object.assign(new Error("产品图片暂存已失效，请重新上传。"), { statusCode: 400 });
    }
    const sourceImage = directImage || record.image;
    if (!sourceImage?.stagedPath) throw Object.assign(new Error("产品图片暂存已失效，请重新上传。"), { statusCode: 400 });
    if ((project.productImages || []).length >= VIDEO_REMIX_LIMITS.maxProductImages) throw Object.assign(new Error("每个项目最多上传 5 张产品参考图。"), { statusCode: 400 });
    if (!String(sourceImage.mimeType || "").startsWith("image/")) throw Object.assign(new Error("产品参考图必须是图片文件。"), { statusCode: 400 });
    const mediaId = `product-${uploadId}`;
    const extension = mediaExtension(sourceImage.mimeType, sourceImage.fileName);
    const stagedPath = `products/${mediaId}${extension}`;
    const targetPath = mediaAbsolutePath(id, stagedPath, { root: videoRemixMediaRoot });
    mkdirSync(resolve(targetPath, ".."), { recursive: true });
    const sourcePath = resolve(stagedImagesRoot, sourceImage.stagedPath);
    copyFileSync(sourcePath, targetPath);
    pendingCopy = targetPath;
    chmodSync(targetPath, 0o600);
    const productImage = { mediaId, fileName: sourceImage.fileName || `${mediaId}${extension}`, mimeType: sourceImage.mimeType, size: sourceImage.size, stagedPath, isPrimary: (project.productImages || []).length === 0 };
    const updated = videoRemixStore.patch(id, { productImages: [...(project.productImages || []), productImage] });
    pendingCopy = null;
    try {
      if (stagedUploadId) stagedUploadStore.patch(stagedUploadId, { claimedBy: id, claimedAt: new Date().toISOString(), consumedAt: new Date().toISOString() });
      cleanupStagedMediaReferences([sourceImage]);
    } catch { console.warn("[video-remix] temporary file cleanup failed"); }
    sendJson(res, 201, { project: publicVideoRemixResult(updated), image: publicVideoRemixResult(updated).productImages.at(-1) });
  } catch (error) {
    if (pendingCopy) { try { unlinkSync(pendingCopy); } catch {} }
    if (directImage?.stagedPath) cleanupStagedImages(uploadId, { root: stagedImagesRoot });
    console.warn("[video-remix] product image upload failed", JSON.stringify({ projectId: id, stage: "product-image-upload", error: error instanceof Error ? error.message : "unknown" }));
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "产品图片上传失败。" });
  }
}

async function handleVideoRemixScriptPatch(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/video-remixes\/([^/?]+)\/script/)?.[1] || "");
  try {
    const body = await readJsonBody(req);
    const project = videoRemixProjectOrNotFound(id, owner);
    if (!project) return sendJson(res, 404, { message: "视频再生项目不存在。" });
    const shots = Array.isArray(body?.shots) ? body.shots.map((shot, index) => {
      const previous = project.shots.find((item) => item.id === shot.id) || {};
      const sourceFrame = previous.sourceFrame || project.frames[0] || null;
      const edits = Object.fromEntries(["startSeconds","endSeconds","sceneSummary","imagePrompt","videoPrompt"]
        .filter(key => Object.hasOwn(shot,key)).map(key=>[key,shot[key]]));
      return { ...previous, ...edits, id: String(shot.id || previous.id || `shot-${String(index + 1).padStart(2, "0")}`), order: index + 1, sourceFrame };
    }) : project.shots;
    const errors = validateVideoRemixDraft({ ...project, shots });
    if (errors.length) throw Object.assign(new Error(errors[0]), { statusCode: 400 });
    const resetGenerated = body?.resetGenerated === true;
    const changedShots = shots.map((shot) => {
      const previous = project.shots.find((item) => item.id === shot.id);
      const imageChanged = previous && ["startSeconds", "endSeconds", "sceneSummary", "imagePrompt"].some((key) => String(previous[key] ?? "") !== String(shot[key] ?? ""));
      if (resetGenerated) return { ...shot, imageStatus: "idle", imageTaskId: "", imageResultUrl: "", imageError: "", imageApprovedAt: null, videoStatus: "idle", videoTaskId: "", videoResultUrl: "", videoError: "" };
      if (imageChanged) return invalidateShotAfterPromptEdit(shot);
      if (previous && previous.videoPrompt !== shot.videoPrompt) return invalidateShotAfterPromptEdit(shot,{videoOnly:true});
      return shot;
    });
    const updated = videoRemixStore.replaceShots(id, changedShots);
    const patched = videoRemixStore.patch(id, { title: String(body?.title ?? project.title).trim().slice(0, 160), overallScript: String(body?.overallScript ?? project.overallScript).trim().slice(0, 10000), status: updated.status === "draft" ? "script_review" : updated.status, error: "" });
    sendJson(res, 200, { project: publicVideoRemixResult(patched) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "脚本保存失败。" });
  }
}

async function handleVideoRemixAnalyze(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/video-remixes\/([^/?]+)\/analyze/)?.[1] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  if (!project) return sendJson(res, 404, { message: "视频再生项目不存在。" });
  if (!project.sourceVideo) return sendJson(res, 400, { message: "请先上传源视频。" });
  if (project.status === "analyzing") return sendJson(res, 409, { message: "项目正在分析中，请稍候。" });
  void analyzeVideoRemixProject(id).catch((error) => console.warn("[video-remix] analysis failed", error instanceof Error ? error.message : error));
  sendJson(res, 202, { project: publicVideoRemixResult(videoRemixStore.patch(id, { status: "analyzing", error: "" })) });
}

async function handleVideoRemixConfirmScript(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/video-remixes\/([^/?]+)\/confirm-script/)?.[1] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  if (!project) return sendJson(res, 404, { message: "视频再生项目不存在。" });
  const errors = validateVideoRemixDraft(project);
  if (!project.sourceVideo) errors.push("请先上传源视频。");
  if (!project.productImages?.length) errors.push("请至少上传 1 张产品参考图。");
  if (errors.length) return sendJson(res, 400, { message: errors[0] });
  const updated = videoRemixStore.patch(id, { scriptConfirmedAt: new Date().toISOString(), status: "script_confirmed", error: "" });
  sendJson(res, 200, { project: publicVideoRemixResult(updated) });
}

async function handleVideoRemixStoryboardGenerate(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/video-remixes\/([^/]+)\/storyboards/)?.[1] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  if (!project) return sendJson(res, 404, { message: "视频再生项目不存在。" });
  if (!project.scriptConfirmedAt) return sendJson(res, 400, { message: "请先确认脚本和产品参考图。" });
  const queued = [];
  try {
    for (const shot of project.shots) {
      if (["queued","running","approved","ready"].includes(shot.imageStatus)) continue;
      queued.push(queueVideoRemixStoryboardShot(project, shot, owner));
    }
    sendJson(res, 202, { project: publicVideoRemixResult(videoRemixStore.patch(id, { status: queued.length ? "running" : project.status, error: "" })), taskIds: queued.map((task) => task.id) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 502), { message: error instanceof Error ? error.message : "分镜图任务创建失败。" });
  }
}

async function handleVideoRemixImageRetry(req, res, owner) {
  const match = req.url.match(/^\/workbench\/video-remixes\/([^/]+)\/shots\/([^/]+)\/retry-image/);
  const id = decodeURIComponent(match?.[1] || "");
  const shotId = decodeURIComponent(match?.[2] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  const shot = project?.shots?.find((item) => item.id === shotId);
  if (!project || !shot) return sendJson(res, 404, { message: "视频再生镜头不存在。" });
  try {
    const task = queueVideoRemixStoryboardShot(project, shot, owner);
    sendJson(res, 202, { project: publicVideoRemixResult(videoRemixStore.get(id)), taskId: task.id });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 502), { message: error instanceof Error ? error.message : "镜头重生成失败。" });
  }
}

function handleVideoRemixImageApprove(req, res, owner) {
  const match = req.url.match(/^\/workbench\/video-remixes\/([^/]+)\/shots\/([^/]+)\/approve-image/);
  const id = decodeURIComponent(match?.[1] || "");
  const shotId = decodeURIComponent(match?.[2] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  const shot = project?.shots?.find((item) => item.id === shotId);
  if (!project || !shot) return sendJson(res, 404, { message: "视频再生镜头不存在。" });
  if (shot.imageStatus !== "ready" || !shot.imageResultUrl) return sendJson(res, 400, { message: "该镜头还没有可确认的分镜图。" });
  const updated = videoRemixStore.patchShot(id, shotId, { imageStatus: "approved", imageApprovedAt: new Date().toISOString(), imageError: "" });
  sendJson(res, 200, { project: publicVideoRemixResult(updated) });
}

async function handleVideoRemixVideoGenerate(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/video-remixes\/([^/]+)\/videos/)?.[1] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  if (!project) return sendJson(res, 404, { message: "视频再生项目不存在。" });
  if (!allStoryboardShotsApproved(project.shots)) return sendJson(res, 400, { message: "请先确认全部分镜图。" });
  const queued = [];
  try {
    for (const shot of project.shots) {
      if (["queued", "running", "done"].includes(shot.videoStatus)) continue;
      queued.push(queueVideoRemixVideoShot(project, shot, owner));
    }
    sendJson(res, 202, { project: publicVideoRemixResult(videoRemixStore.patch(id, { status: queued.length ? "running" : project.status, error: "" })), taskIds: queued.map((task) => task.id) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 502), { message: error instanceof Error ? error.message : "视频任务创建失败。" });
  }
}

async function handleVideoRemixVideoRetry(req, res, owner) {
  const match = req.url.match(/^\/workbench\/video-remixes\/([^/]+)\/shots\/([^/]+)\/retry-video/);
  const id = decodeURIComponent(match?.[1] || "");
  const shotId = decodeURIComponent(match?.[2] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  const shot = project?.shots?.find((item) => item.id === shotId);
  if (!project || !shot) return sendJson(res, 404, { message: "视频再生镜头不存在。" });
  if (shot.imageStatus !== "approved") return sendJson(res, 400, { message: "请先确认该镜头的分镜图。" });
  try {
    const task = queueVideoRemixVideoShot(project, shot, owner);
    sendJson(res, 202, { project: publicVideoRemixResult(videoRemixStore.get(id)), taskId: task.id });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 502), { message: error instanceof Error ? error.message : "视频重生成失败。" });
  }
}

function handleVideoRemixMedia(req, res, owner) {
  const match = req.url.match(/^\/workbench\/video-remixes\/([^/]+)\/media\/([^/?]+)/);
  const id = decodeURIComponent(match?.[1] || "");
  const mediaId = decodeURIComponent(match?.[2] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  if (!project) return sendJson(res, 404, { message: "视频再生项目不存在。" });
  const media = mediaId === "source-video"
    ? project.sourceVideo
    : project.frames.find((item) => item.mediaId === mediaId) || project.productImages.find((item) => item.mediaId === mediaId);
  if (!media?.stagedPath) return sendJson(res, 404, { message: "项目媒体不存在。" });
  try {
    const path = resolveProjectMediaPath(id, media.stagedPath, { root: videoRemixMediaRoot });
    void sendMediaFile(req, res, path, media.mimeType || "application/octet-stream");
  } catch {
    sendJson(res, 404, { message: "项目媒体不存在。" });
  }
}

function handleVideoRemixDelete(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/video-remixes\/([^/?]+)/)?.[1] || "");
  const project = videoRemixProjectOrNotFound(id, owner);
  if (!project) return sendJson(res, 404, { message: "视频再生项目不存在。" });
  videoRemixStore.remove(id);
  for (const task of taskStore.list().filter((item) => item.remixProjectId === id)) taskStore.remove(task.id);
  void removeVideoRemixDirectory(id, { root: videoRemixMediaRoot }).catch((error) => console.warn("[video-remix] media cleanup failed", error instanceof Error ? error.message : error));
  sendJson(res, 200, { ok: true });
}

function claimVideoMedia(media, owner, taskIdentifier, uploadStore) {
  if (!media?.stagedUploadId) return media;
  const record = uploadStore.get(media.stagedUploadId);
  if (!record) throw Object.assign(new Error("视频或首尾帧上传不可用，请重新上传。"), { statusCode: 400 });
  return claimUpload(uploadStore, record, owner, taskIdentifier).media;
}

function claimVideoReferences(input, owner, taskIdentifier, uploadStore) {
  return {
    ...input,
    referenceImages: (input.referenceImages || []).map((media) => claimVideoMedia(media, owner, taskIdentifier, uploadStore)),
    ...(input.motionVideo ? { motionVideo: claimVideoMedia(input.motionVideo, owner, taskIdentifier, uploadStore) } : {}),
  };
}

function createWorkbenchTask(input, owner, { uploadStore = stagedUploadStore, authorizedModule = null, reservedId } = {}) {
  if (!authorizedModule && (input?.remixProjectId || input?.remixShotId || input?.remixStage || input?.credentialScope)) throw Object.assign(new Error("任务包含不允许的内部参数。"), { statusCode: 400 });
  const module = authorizedModule || (input?.kind === "video" ? "video" : input?.mode === "product-cutout" ? "cutout" : input?.preset === "print-extraction" ? "print" : "image");
  if (!canUseModule(owner, module)) throw Object.assign(new Error("你没有此模块的使用权限。"), { statusCode: 403 });
  const ownerInfo = ownerIdentity(owner);
  const remixMetadata = authorizedModule === "remix" ? { remixProjectId: input.remixProjectId, remixShotId: input.remixShotId, remixStage: input.remixStage } : {};
  if (input?.kind === "video") {
    if (isVolcanoVideoTaskInput(input)) throw Object.assign(new Error("火山官方视频请使用专用接口创建任务。"), { statusCode: 400 });
    const normalized = { ...input, kind: "video" };
    const errors = validateVideoInput(normalized);
    if (errors.length) throw Object.assign(new Error(errors[0]), { statusCode: 400 });
    const id = reservedId ?? taskId();
    const claimed = claimVideoReferences(normalized, ownerInfo, id, uploadStore);
    return createTaskAndUsage({ id, owner: ownerInfo, kind: "video", ...remixMetadata, expectedPredictionCount: 1, status: "queued", input: claimed, results: [], error: "", predictionId: null, predictionIds: [] });
  }
  if (input?.mode === "product-cutout") {
    const normalized = normalizeCutoutInput(input);
    const images = Array.isArray(input.images) ? input.images : [];
    const errors = validateCutoutInput(normalized, images);
    if (errors.length) throw Object.assign(new Error(errors[0]), { statusCode: 400 });
    const id = reservedId ?? taskId();
    const referencedUploads = images.filter((image) => image?.stagedUploadId);
    if (referencedUploads.length > 0 && referencedUploads.length !== images.length) {
      throw Object.assign(new Error("图片上传状态不一致，请重新上传后再试。"), { statusCode: 400 });
    }
    const stagedImages = referencedUploads.length > 0
      ? claimStagedUploadReferences(images, { owner: ownerInfo.username, accountId: ownerInfo.accountId, taskId: id, store: uploadStore })
      : stageImagesLocally(images, { taskId: id, root: stagedImagesRoot, maxBytes: maxImportedImageBytes });
    return createTaskAndUsage({
      id,
      owner: ownerInfo,
      kind: "image",
      expectedPredictionCount: 1,
      status: "queued",
      input: { ...normalized, mode: "product-cutout", provider: "bria", nanoModel: "bria-extract-object", images: stagedImages },
      results: [],
      error: "",
      predictionId: null,
      predictionIds: [],
    });
  }
  if (!input?.prompt?.trim()) throw Object.assign(new Error("请先输入提示词。"), { statusCode: 400 });
  normalizeRequestOptions(input);
  const id = reservedId ?? taskId();
  const images = Array.isArray(input.images) ? input.images : [];
    if (isGrokImageRequest(input)) {
      const errors = validateGrokImageInput(input, images);
      if (errors.length) throw Object.assign(new Error(errors[0]), { statusCode: 400 });
    }
    if (isKlingImageRequest(input)) {
      const errors = validateKlingImageInput(input, images);
      if (errors.length) throw Object.assign(new Error(errors[0]), { statusCode: 400 });
    }
  validateReferenceImageCount(images, maxReferenceImages);
  const referencedUploads = images.filter((image) => image?.stagedUploadId);
  if (referencedUploads.length > 0 && referencedUploads.length !== images.length) {
    throw Object.assign(new Error("图片上传状态不一致，请重新上传后再试。"), { statusCode: 400 });
  }
  const stagedImages = referencedUploads.length > 0
    ? claimStagedUploadReferences(images, { owner: ownerInfo.username, accountId: ownerInfo.accountId, taskId: id, store: uploadStore })
    : stageImagesLocally(images, { taskId: id, root: stagedImagesRoot, maxBytes: maxImportedImageBytes });
  return createTaskAndUsage({ id, owner: ownerInfo, kind: "image", ...remixMetadata, expectedPredictionCount: isGrokImageRequest(input) || isKlingImageRequest(input) || isEditMultiRequest(input) ? 1 : Math.max(1, Math.min(8, Number(input.count) || 1)), status: "queued", input: { ...input, kind: "image", images: stagedImages }, results: [], error: "", predictionId: null, predictionIds: [] });
}

async function handleTasksCreate(req, res, owner, videoOnly = false) {
  try {
    const input = await readJsonBody(req);
    if (videoOnly && input?.kind !== "video") throw Object.assign(new Error("该接口只接受视频任务。"), { statusCode: 400 });
    const task = await createWorkbenchTask(input, owner);
    taskScheduler.enqueue(task);
    sendJson(res, 201, { task: publicTask(task) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 502), { message: error instanceof Error ? error.message : "无法创建任务。" });
  }
}

function requireVolcanoVideoUser(req, res) {
  const user = requireUser(req, res);
  if (!user) return null;
  if (!canUseVolcanoVideo(user)) {
    sendJson(res, 403, { message: "你尚未获得火山官方视频的使用权限。" });
    return null;
  }
  return user;
}

function busyVideoAccount(accountId) {
  return taskStore.list(accountId).some(task => isVolcanoVideoTask(task) && blocksBindingChange(task));
}

const volcanoBindings = createVolcanoBindings({
  read: () => usersStore().users, write: users => writeUsersStore({ users }),
  keys: volcanoAccountKeyStore, busy: busyVideoAccount,
});
volcanoBindings.migrate();
const videoGallery = createVideoGallery({root: volcanoVideoResultsRoot, taskStore, getUsers: () => usersStore().users});

function isCmeVolcanoCredential(credential) {
  return credential?.provider === "cme";
}

function volcanoModelsForCredential(credential) {
  return isCmeVolcanoCredential(credential) ? CME_VIDEO_MODELS : VOLCANO_VIDEO_MODELS;
}

function volcanoVideoClient(task, timeoutMs) {
  const cme = isCmeVolcanoCredential(task.volcanoCredential);
  return createVolcanoVideoClient({
    apiKey: volcanoKeyForTask(task),
    ...(cme ? { baseUrl: CME_VIDEO_API_BASE_URL, fetchImpl: cmeVideoFetch } : {}),
    onTiming: timing => console.info("[volcano-video] upstream", JSON.stringify({ taskId:task.id, ...timing })),
    timeoutMs: timeoutMs ?? Number((cme ? process.env.CME_SEEDANCE_REQUEST_TIMEOUT_MS : process.env.ARK_VIDEO_REQUEST_TIMEOUT_MS) || 240_000),
  });
}

function volcanoKeyForTask(task) {
  return volcanoBindings.forTask(task.accountId, task.volcanoCredential);
}

const volcanoKeyForAccount = volcanoBindings.select;

function handleVolcanoVideoCapabilities(req, res) {
  const user = requireVolcanoVideoUser(req, res);
  if (!user) return;
  let configurationMessage = "";
  let provider;
  let models = {};
  try {
    const credential = volcanoKeyForAccount(user.accountId);
    provider = credential.provider;
    models = volcanoModelsForCredential(credential);
  } catch (error) {
    configurationMessage = error.message;
  }
  sendJson(res, 200, {
    capabilities: {
      provider,
      estimatePricing: videoEstimatePricing(user, provider, models),
      teamGallery: true,
      configured: !configurationMessage,
      configurationMessage,
      models: Object.entries(models).filter(([, model]) => Boolean(model.apiModelId)).map(([id, model]) => ({ id, label: model.label, minDuration: model.minDuration, maxDuration: model.maxDuration, maxImages: model.maxImages, maxVideos: model.maxVideos, maxAudios: model.maxAudios, maxReferenceVideoDuration: model.maxReferenceVideoDuration, maxTotalReferenceVideoDuration: model.maxTotalReferenceVideoDuration, resolutions: model.resolutions })),
      unavailableModels: Object.values(models).filter(model => !model.apiModelId).map(model => model.label),
      ratios: ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16", "21:9"],
      resolutions: ["480p", "720p", "1080p"],
    },
  });
}

function volcanoVideoFingerprint(input) {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

function enqueueVolcanoVideoTask(owner, normalized, idempotencyKey, fingerprint, retryOf = null, submissionDigest = null) {
  const existing = taskStore.list(owner.accountId).find((task) => isVolcanoVideoTask(task)
    && task.accountId === owner.accountId
    && task.input?.idempotencyKey === idempotencyKey);
  if (existing) {
    if (existing.input.requestFingerprint !== fingerprint) throw Object.assign(new Error("该提交编号已用于另一组参数，请重新提交。"), { statusCode: 409 });
    return { task: existing, created: false };
  }

  const active = taskStore.list().filter((task) => isVolcanoVideoTask(task)
    && task.accountId === owner.accountId
    && ["queued", "running", "cancel_requested"].includes(task.status));
  if (active.length >= 10) throw Object.assign(new Error("当前账号最多同时保留 10 个排队或运行中的火山视频任务。"), { statusCode: 429 });

  const volcanoCredential = volcanoKeyForAccount(owner.accountId);
  const errors = validateVolcanoVideoInput(normalized, null, volcanoModelsForCredential(volcanoCredential));
  if (errors.length) throw Object.assign(new Error(errors[0]), { statusCode: 400 });
  const id = taskId();
  const ownerInfo = ownerIdentity(owner);
  const firstFrameImage = normalized.firstFrameImage
    ? normalized.firstFrameImage.stagedPath
      ? normalized.firstFrameImage
      : claimStagedUploadReferences([normalized.firstFrameImage], {
        owner: ownerInfo.username,
        accountId: ownerInfo.accountId,
        taskId: id,
        store: stagedUploadStore,
      })[0]
    : null;
  const references = normalized.referenceImages || [];
  const referenceImages = retryOf ? references : claimStagedUploadReferences(references, { owner: ownerInfo.username, accountId: ownerInfo.accountId, taskId: id, store: stagedUploadStore });
  const input = {
    ...normalized,
    ...(firstFrameImage ? { firstFrameImage } : {}),
    referenceImages,
    kind: "video",
    provider: "volcano-official",
    modelId: normalized.model,
    idempotencyKey,
    requestFingerprint: fingerprint,
  };
  const task = createTaskAndUsage({
    id, owner: ownerInfo, kind: "video", expectedPredictionCount: 1, status: "queued",
    input, results: [], error: "", predictionId: null, predictionIds: [], retryOf, volcanoCredential,
    submissionDigest, submissionTag: randomBytes(32).toString("hex"),
  });
  taskScheduler.enqueue(task);
  return { task, created: true };
}

async function handleVolcanoVideoTaskCreate(req, res) {
  const owner = requireVolcanoVideoUser(req, res);
  if (!owner) return;
  try {
    const body = await readJsonBody(req);
    const normalized = normalizeVolcanoVideoInput(body);
    const idempotencyKey = String(body?.idempotencyKey || "").trim();
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(idempotencyKey)) throw Object.assign(new Error("提交编号无效，请刷新后重试。"), { statusCode: 400 });
    const fingerprint = volcanoVideoFingerprint(normalized);
    const existing = taskStore.list(owner.accountId).find((task) => isVolcanoVideoTask(task)
      && task.accountId === owner.accountId
      && task.input?.idempotencyKey === idempotencyKey);
    if (existing) {
      if (existing.input.requestFingerprint !== fingerprint) throw Object.assign(new Error("该提交编号已用于另一组参数，请重新提交。"), { statusCode: 409 });
      sendJson(res, 200, { task: publicTask(existing) });
      return;
    }
    if (normalized.firstFrameImage?.stagedPath || normalized.referenceImages?.some(image => image.stagedPath)) throw Object.assign(new Error("请重新上传参考图片。"), { statusCode: 400 });
    const referenceVideoDurations = [];
    for (const reference of normalized.references || []) {
      if (!reference.assetId) {
        if (reference.type === "video") referenceVideoDurations.push(null);
        continue;
      }
      const asset = assetLibrary.get(reference.assetId, owner);
      if (!asset || (reference.type === "image" && asset.kind !== "image") || (reference.type === "video" && asset.kind !== "video")) {
        throw Object.assign(new Error("参考素材不存在或无权访问，请重新选择。"), { statusCode: 400 });
      }
      if (reference.type === "video" && !["video/mp4", "video/quicktime"].includes(asset.mimeType)) {
        throw Object.assign(new Error("视频参考仅支持 MP4 或 MOV 文件。"), { statusCode: 400 });
      }
      if (reference.type === "video") referenceVideoDurations.push(asset.durationSeconds);
    }
    const models = volcanoModelsForCredential(volcanoKeyForAccount(owner.accountId));
    const errors = validateVolcanoVideoInput(body, referenceVideoDurations, models);
    if (errors.length) throw Object.assign(new Error(errors[0]), { statusCode: 400 });
    const queued = enqueueVolcanoVideoTask(owner, normalized, idempotencyKey, fingerprint, null, volcanoVideoFingerprint(body));
    sendJson(res, queued.created ? 202 : 200, { task: publicTask(queued.task) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "无法创建视频任务。" });
  }
}

function missingVideoReferences(task, owner) {
  return [task.input.firstFrameImage, ...(task.input.referenceImages || [])].filter(Boolean)
    .some(image => !image.stagedPath || !existsSync(join(stagedImagesRoot, image.stagedPath))) ||
    (task.input.references || []).some(ref => ref.assetId && (!assetLibrary.get(ref.assetId, owner) || !existsSync(join(assetFilesRoot, ref.assetId))));
}

function publicVideoTask(task, owner) {
  const result = publicTask(task);
  if (!inBillingPeriod(task.createdAt)) result.excludedFromBilling = true;
  const estimate = videoCostForOwner(task,owner);
  if (estimate !== null) result.estimatedMicroCny = estimate;
  result.missingReferences = missingVideoReferences(task, owner);
  if (task.status === "done") {
    const file = statSync(join(volcanoVideoResultsRoot, task.id + ".mp4"), {throwIfNoEntry:false});
    if (!file?.isFile() || !file.size || Date.now() - file.mtimeMs > RESULT_RETENTION_MS) {
      result.resultExpired = true;
      result.results = [];
    }
  }
  if (result.resumeAvailable) {
    try { volcanoKeyForTask(task); }
    catch (error) { result.resumeAvailable = false; result.retryable = false; result.warning = error.message; }
  }
  return result;
}

async function reconcileVideoSubmission(res, owner, id) {
  const task = taskStore.get(id);
  if (!isVolcanoVideoTask(task) || task.accountId !== owner.accountId) return sendJson(res,404,{message:"未找到任务。"});
  if (task.reviewClosedAt || !task.submissionUncertain || task.providerTaskId) return sendJson(res,409,{message:"任务已有处理结果，请刷新。"});
  const manual = "无法唯一匹配上游记录。请管理员按提交时间和任务编号核对账单，系统不会再次提交。";
  if (!task.submissionTag) return sendJson(res,409,{message:manual});
  try {
    const {items} = await volcanoVideoClient(task).recentTasks();
    const current = taskStore.get(id);
    if (!current?.submissionUncertain || current.reviewClosedAt || current.providerTaskId) return sendJson(res,409,{message:"任务状态已更新，请刷新。"});
    volcanoKeyForTask(current);
    const providerTaskId = matchingSubmission(current, items, taskStore.list());
    if (!providerTaskId && Array.isArray(items) && !items.some(item => item?.safety_identifier === current.submissionTag)) {
      return sendJson(res,409,{message:"上游近期记录中暂未找到这次提交。请稍后再次核对，或让管理员按提交时间核对账单。"});
    }
    if (!providerTaskId) return sendJson(res,409,{message:manual});
    const recovered = patchTaskAndUsage(id, {providerTaskId, status:"queued",submissionUncertain:false,error:"",warning:"",resumeAvailable:true});
    taskScheduler.enqueue(recovered);
    sendJson(res,200,{task:publicVideoTask(recovered,owner),message:"找到对应任务，正在恢复结果。"});
  } catch {
    sendJson(res,503,{message:"原渠道暂时无法核对，请联系管理员。未重新提交。"});
  }
}

function handleVolcanoVideoTaskList(res, owner) {
  const tasks = taskStore.list(owner.accountId).filter((task) => isVolcanoVideoTask(task) && ownsTask(task, owner))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map(task => publicVideoTask(task, owner));
  sendJson(res, 200, { tasks });
}

function handleVolcanoVideoTaskGet(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/volcano-video\/tasks\/([^/?]+)/)?.[1] || "");
  const task = taskStore.get(id);
  if (!isVolcanoVideoTask(task) || !ownsTask(task, owner)) return sendJson(res, 404, { message: "视频任务不存在。" });
  sendJson(res, 200, { task: publicVideoTask(task,owner) });
}

const videoLinks = createVideoLinks({
  root: volcanoVideoResultsRoot, secret: sessionSecret(),
  readTask: id => taskStore.get(id),
  canDownload: accountId => {
    const user = usersStore().users.find(item => item.accountId === accountId);
    return Boolean(user && canUseVolcanoVideo(user));
  },
  query: task => volcanoVideoClient(task, 4500).getTask(task.providerTaskId),
});

async function handleVideoLink(req, res, id) {
  const user = requireVolcanoVideoUser(req, res);
  if (!user) return;
  if (!req.headers["x-workbench-account"]) return sendJson(res, 412, {message:"请刷新后重试。"});
  try {
    const link = await videoLinks.issue(id, user.accountId);
    if (!link) return sendJson(res, 404, {message:"成片不存在或已过期。"});
    return sendJson(res, 200, link);
  } catch {
    return sendJson(res, 503, {message:"暂时无法获取链接，请使用备用下载。"});
  }
}

function handleSharedVideo(req, res, id) {
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  try {
    const ticket = new URL(req.url, "http://localhost").searchParams.get("ticket");
    const entry = videoLinks.verify(id, ticket);
    if (entry) return sendMediaFile(req, res, entry.path, "video/mp4", "seedance-" + id + ".mp4", entry.version);
  } catch {
    // Invalid, revoked and missing links have the same public response.
  }
  return sendJson(res, 404, {message:"下载链接无效或已过期，请重新获取。"});
}

async function handleVolcanoVideoMedia(req, res, owner, id, resource) {
  const task = taskStore.get(id);
  if (!isVolcanoVideoTask(task) || !ownsTask(task, owner) || task.status !== "done") return sendJson(res, 404, { message: "视频结果不存在。" });
  const path = join(volcanoVideoResultsRoot, `${id}.mp4`);
  if (resource === "media") {
    const download = new URL(req.url, "http://localhost").searchParams.get("download") === "1";
    return sendMediaFile(req, res, path, "video/mp4", download ? `seedance-${id}.mp4` : null);
  }
  try {
    const file = statSync(path, { throwIfNoEntry: false });
    if (!file?.isFile() || !file.size) return sendJson(res, 404, {message:"视频结果不存在或已过期。"});
    await sendVolcanoPoster(res, { path, version: file.mtimeMs });
  } catch {
    sendJson(res, 503, {message:"暂时无法加载视频封面。"});
  }
}

async function sendVolcanoPoster(res, entry) {
  const bytes = await galleryPoster(entry);
  res.writeHead(200, {"Content-Type":"image/jpeg", "Content-Length":bytes.length, "X-Content-Type-Options":"nosniff"});
  res.end(bytes);
}

async function handleVideoGallery(req, res, id, resource) {
  const viewer = requireVolcanoVideoUser(req, res);
  if (!viewer) return;
  try {
    if (!id) return sendJson(res, 200, {videos: videoGallery.list(viewer)});
    const entry = videoGallery.get(viewer, id);
    if (!entry) return sendJson(res, 404, {message: "视频不存在或已过期。"});
    if (resource === "media") return sendMediaFile(req, res, entry.path, "video/mp4");
    await sendVolcanoPoster(res, entry);
  } catch {
    sendJson(res, 503, {message: "暂时无法加载团队成片，请稍后刷新。"});
  }
}

async function sendMediaFile(req, res, path, mimeType, downloadName, expectedVersion) {
  let file;
  try {
    // Results are published by atomic rename. A replacement, even of the same
    // length, must invalidate any ranges already collected by a downloader.
    file = await openFile(path, "r");
    const stats = await file.stat();
    if (res.destroyed) return;
    if (!stats.isFile() || !stats.size) return sendJson(res, 404, {message: "媒体文件不存在或已过期。"});
    const { size } = stats;
    const version = videoFileVersion(stats);
    if (expectedVersion && version !== expectedVersion) return sendJson(res, 404, {message:"成片已更新，请重新获取链接。"});
    const etag = '"' + version + '"';
    const validator = req.headers["if-range"];
    const range = !validator || validator === etag ? req.headers.range : undefined;
    let start = 0;
    let end = size - 1;
    let status = 200;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) {
        res.writeHead(416, { "content-range": `bytes */${size}`, "accept-ranges": "bytes" });
        res.end();
        return;
      }
      if (!match[1]) {
        const suffixLength = Number(match[2]);
        start = Math.max(0, size - suffixLength);
      } else {
        start = Number(match[1]);
        end = match[2] ? Math.min(end, Number(match[2])) : end;
      }
      if (start >= size || end < start) {
        res.writeHead(416, { "content-range": `bytes */${size}`, "accept-ranges": "bytes" });
        res.end();
        return;
      }
      status = 206;
    }
    res.writeHead(status, {
      "content-type": mimeType,
      "content-length": end - start + 1,
      etag,
      ...(downloadName ? { "content-disposition": `attachment; filename="${downloadName}"` } : {}),
      "accept-ranges": "bytes",
      ...(status === 206 ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
      "cache-control": "private, no-store, no-transform",
      "x-content-type-options": "nosniff",
    });
    if (req.method === "HEAD") return res.end();
    const stream = file.createReadStream({ start, end });
    file = undefined; // the stream now owns the descriptor
    stream.on("error", () => res.destroy());
    res.on("close", () => stream.destroy());
    stream.pipe(res);
  } catch {
    if (res.headersSent) return res.destroy();
    sendJson(res, 404, { message: "媒体文件不存在或已过期。" });
  } finally {
    if (file) await file.close().catch(() => {});
  }
}

async function handleVolcanoVideoTaskCancel(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/volcano-video\/tasks\/([^/?]+)\/cancel/)?.[1] || "");
  const task = taskStore.get(id);
  if (!isVolcanoVideoTask(task) || !ownsTask(task, owner)) return sendJson(res, 404, { message: "视频任务不存在。" });
  if (["done", "error", "cancelled"].includes(task.status)) return sendJson(res, 200, { task: publicTask(task) });
  if (!task.providerTaskId) {
    if (task.submissionStartedAt) return sendJson(res, 409, { message: "正在确认上游任务状态，暂时无法取消。" });
    return sendJson(res, 200, { task: publicTask(patchTaskAndUsage(id, { status: "cancelled", cancelledAt: new Date().toISOString() })) });
  }
  try {
    await volcanoVideoClient(task).deleteTask(task.providerTaskId);
    const cancelled = patchTaskAndUsage(id, { status: "cancelled", providerStatus: "cancelled", cancelledAt: new Date().toISOString() });
    sendJson(res, 200, { task: publicTask(cancelled) });
  } catch (error) {
    const statusCode = Number(error?.statusCode || 502);
    if (error?.code === "VOLCANO_KEY_UNAVAILABLE") return sendJson(res, statusCode, { message: error.message });
    sendJson(res, statusCode, { message: statusCode === 409 ? "该任务已开始生成，当前渠道暂不支持取消。" : "暂时无法向视频渠道确认取消状态，请稍后重试。" });
  }
}

async function handleVolcanoVideoTaskRetry(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/volcano-video\/tasks\/([^/?]+)\/retry/)?.[1] || "");
  const task = taskStore.get(id);
  if (!isVolcanoVideoTask(task) || !ownsTask(task, owner)) return sendJson(res, 404, { message: "视频任务不存在。" });
  if (!canUseVolcanoVideo(owner)) return sendJson(res, 403, { message: "你尚未获得火山官方视频的使用权限。" });
  if (task.status !== "error") return sendJson(res, 409, { message: "只有失败的任务可以重试。" });
  if (task.resumeAvailable && task.providerTaskId) {
    try {
      volcanoKeyForTask(task);
    } catch (error) {
      return sendJson(res, 503, { message: error.message });
    }
    const resumed = patchTaskAndUsage(task.id, { status: "queued", error: "", warning: "" });
    taskScheduler.enqueue(resumed);
    sendJson(res, 202, { task: publicTask(resumed) });
    return;
  }
  if (task.submissionUncertain) return sendJson(res, 409, { message: "上游提交状态不确定，不能直接重试以免重复生成。" });
  if (task.retryable === false) return sendJson(res, 409, { message: "该任务无法安全重试，请新建一个任务。" });
  if (missingVideoReferences(task, owner)) return sendJson(res, 409, { message: "原素材已过期或不可用，请重新选择素材。" });
  const existingRetry = taskStore.list().find((item) => item.retryOf === task.id && isVolcanoVideoTask(item) && ownsTask(item, owner));
  if (existingRetry) return sendJson(res, 200, { task: publicTask(existingRetry) });
  try {
    const normalized = normalizeVolcanoVideoInput(task.input);
    const idempotencyKey = randomBytes(18).toString("base64url");
    const fingerprint = volcanoVideoFingerprint(normalized);
    const queued = enqueueVolcanoVideoTask(owner, normalized, idempotencyKey, fingerprint, task.id);
    sendJson(res, queued.created ? 202 : 200, { task: publicTask(queued.task) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "无法重试视频任务。" });
  }
}

function handleTasksList(res, owner, module = null) {
  sendJson(res, 200, { tasks: taskStore.list(owner.accountId).filter((task) => !task.suiteId && task.kind !== "suite" && !isVolcanoVideoTask(task) && (!module || moduleForTask(task) === module) && canUseModule(owner, moduleForTask(task)) && (task.accountId ? task.accountId === owner.accountId : task.owner === owner.username)).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map(publicTask) });
}

function ownsTask(task, owner) {
  return Boolean(task && (task.accountId ? task.accountId === owner.accountId : task.owner === owner.username));
}

function retryWorkbenchTask(task, owner, reservedId) {
  return retryOrdinary(task, {
    list:() => taskStore.list(owner.accountId), patch:patchTaskAndUsage,
    create:input => createTaskAndUsage({...input, id:reservedId ?? taskId(), owner}),
    enqueue:item => taskScheduler.enqueue(item),
  });
}

function handleTaskRetry(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/tasks\/([^/]+)\/retry/)?.[1] || "");
  const task = taskStore.get(id);
  if (isVolcanoVideoTask(task)) return sendJson(res, 404, { message: "任务不存在。" });
  if (task && !ownsTask(task, owner)) return sendJson(res, 404, { message: "Task not found." });
  if (!task || task.owner !== owner.username) return sendJson(res, 404, { message: "任务不存在。" });
  if (!canUseModule(owner, moduleForTask(task))) return sendJson(res, 403, { message: "你没有此模块的使用权限。" });
  try {
    const retry = retryWorkbenchTask(task, owner);
    sendJson(res, retry.id === task.id ? 202 : 201, {task:publicTask(retry)});
  } catch (error) {
    sendJson(res, error.statusCode || 500, {message:error.statusCode ? error.message : "无法恢复任务，请刷新后核对。"});
  }
}

function handleTaskCancel(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/tasks\/([^/]+)\/cancel/)?.[1] || "");
  const task = taskStore.get(id);
  if (isVolcanoVideoTask(task)) return sendJson(res, 404, { message: "任务不存在。" });
  if (task && !ownsTask(task, owner)) return sendJson(res, 404, { message: "Task not found." });
  if (!task || task.owner !== owner.username) return sendJson(res, 404, { message: "任务不存在。" });
  if (!canUseModule(owner, moduleForTask(task))) return sendJson(res, 403, { message: "你没有此模块的使用权限。" });
  try {
    sendJson(res, 200, { task: publicTask(cancelOrdinary(task, patchTaskAndUsage)) });
  } catch (error) {
    sendJson(res, error.statusCode || 500, {message:error.statusCode ? error.message : "无法取消任务，请刷新后核对。"});
  }
}

function requireUser(req, res) {
  const user = currentUser(req);
  if (!user) {
    sendJson(res, 401, { message: "Please sign in to continue." });
    return null;
  }
  if (req.headers["x-workbench-account"] && req.headers["x-workbench-account"] !== user.accountId) {
    sendJson(res, 412, {message:"登录账号已切换，已停止本次请求。请刷新页面后使用当前账号。"});
    return null;
  }
  return user;
}

function requireAdmin(req, res) {
  const user = requireUser(req, res);
  if (!user) return null;
  if (user.role !== "admin") {
    sendJson(res, 403, { message: "Administrator access is required." });
    return null;
  }
  return user;
}

function publicAsset(asset, actor) {
  const mediaUrl = asset.videoReference || !canUseModule(actor, "assets")
    ? `/workbench/volcano-video/references/${asset.id}/media`
    : `/workbench/assets/${asset.id}/media`;
  return { id: asset.id, name: asset.name, kind: asset.kind, mimeType: asset.mimeType, size: asset.size, ...(asset.width ? { width: asset.width } : {}), ...(asset.height ? { height: asset.height } : {}), ...(asset.durationSeconds ? { durationSeconds: asset.durationSeconds } : {}), shared: asset.shared, owner: asset.owner, createdAt: asset.createdAt, updatedAt: asset.updatedAt, canEdit: actor.role === "admin" || actor.accountId === asset.accountId, url: mediaUrl };
}

function publicVideoTemplate(template, actor) {
  const assets = template.assetIds.map((id) => {
    const stored = assetLibrary.assets.find((item) => item.id === id);
    return stored?.videoReference || canUseModule(actor, "assets") ? assetLibrary.get(id, actor) : null;
  });
  return { id: template.id, name: template.name, owner: template.owner, shared: template.shared, settings: template.settings, references: template.references || [], referenceMode: template.referenceMode || "reference", createdAt: template.createdAt, updatedAt: template.updatedAt, canEdit: actor.role === "admin" || actor.accountId === template.accountId, assets: assets.filter(Boolean).map((asset) => publicAsset(asset, actor)), missingAssetCount: assets.filter((asset) => !asset).length };
}

function validateCanvasReferences(graph, actor) {
  const clean = validateCanvasGraph(graph);
  for (const node of clean.nodes) {
    if (node.type === "asset") {
      const asset = assetLibrary.get(node.refId, actor);
      if (!asset || (!canUseModule(actor, "assets") && !asset.videoReference)) throw new Error("画布引用的素材不存在或无权访问。");
    } else {
      const task = taskStore.get(node.refId);
      if (!isVolcanoVideoTask(task) || !ownsTask(task, actor) || (node.type === "result" && task.status !== "done")) throw new Error("画布引用的视频任务或结果不存在。");
    }
  }
  return clean;
}

function validateCanvasClipReferences(clips, actor) {
  const clean = validateCanvasClips(clips);
  for (const clip of clean) {
    const task = taskStore.get(clip.taskId);
    if (!isVolcanoVideoTask(task) || !ownsTask(task, actor) || task.status !== "done") throw new Error("时间线只能使用本人已完成的视频任务。");
  }
  return clean;
}

function publicCanvasExport(job) {
  return { expiresAt: job.expiresAt, id: job.id, canvasId: job.canvasId, status: job.status, createdAt: job.createdAt, updatedAt: job.updatedAt, ...(job.url ? { url: job.url } : {}), ...(job.error ? { error: job.error } : {}) };
}

function handleCanvasExportCreate(res, canvasId, actor) {
  const canvas = videoCanvases.get(canvasId, actor);
  if (!canvas) return sendJson(res, 404, { message: "画布不存在或无权访问。" });
  const active = [...videoCanvasExportJobs.values()].some((job) => job.canvasId === canvasId && job.accountId === actor.accountId && ["queued", "running"].includes(job.status));
  if (active) return sendJson(res, 409, { message: "该画布正在导出，请等待当前合成完成。" });
  const runningExports = [...videoCanvasExportJobs.values()].filter((job) => ["queued", "running"].includes(job.status)).length;
  if (runningExports >= 2) return sendJson(res, 429, { message: "当前已有两个视频正在合成，请稍后再试。" });
  let clips;
  try { clips = validateCanvasClipReferences(canvas.clips || [], actor); }
  catch (error) { return sendJson(res, 400, { message: error instanceof Error ? error.message : "时间线片段无效。" }); }
  if (!clips.length) return sendJson(res, 400, { message: "请先将已完成的视频片段加入时间线。" });
  const job = { id: randomBytes(16).toString("hex"), canvasId, accountId: actor.accountId, status: "queued", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), url: "", error: "" };
  canvasExportStore.create(job);
  videoCanvasExportJobs.set(job.id, job);
  sendJson(res, 202, { export: publicCanvasExport(job) });
  void (async () => {
    const stem = `${canvasId}-${job.id}`;
    const finalPath = join(videoCanvasExportsRoot, `${stem}.mp4`);
    const temporaryPath = join(videoCanvasExportsRoot, `${stem}.tmp.mp4`);
    job.status = "running"; job.updatedAt = new Date().toISOString();
    try {
      mkdirSync(videoCanvasExportsRoot, { recursive: true, mode: 0o700 });
      canvasExportStore.patch(job.id,job);
      await renderVideoCanvas({
        clips: clips.map((clip) => ({ ...clip, path: join(volcanoVideoResultsRoot, `${clip.taskId}.mp4`) })),
        outputPath: temporaryPath,
        root: volcanoVideoResultsRoot,
        ffmpegPath,
        ffprobePath: ffprobePackage?.path,
        aspectRatio: canvas.aspectRatio || "9:16",
      });
      renameSync(temporaryPath, finalPath);
      job.status = "done";
      job.expiresAt = new Date(Date.now()+30*86400000).toISOString();
      job.url = `/workbench/volcano-video/canvases/${canvasId}/exports/${job.id}/media`;
      job.updatedAt = new Date().toISOString();
    } catch (error) {
      try { if (existsSync(temporaryPath)) unlinkSync(temporaryPath); } catch { /* Keep the export error. */ }
      job.status = "error";
      job.error = error instanceof Error ? error.message : "视频合成失败，请稍后重试。";
      job.updatedAt = new Date().toISOString();
    } finally {
      try { canvasExportStore.patch(job.id,job); } catch { console.error("[canvas] unable to persist export status", job.id); }
    }
  })();
}

async function handleVideoTemplateCreate(req, res, actor) {
  const saved = [];
  try {
    const body = await readJsonBody(req);
    const task = taskStore.get(String(body?.taskId || ""));
    if (!isVolcanoVideoTask(task) || !ownsTask(task, actor) || task.status !== "done") throw new Error("只能将自己的已完成视频保存为样片。");
    const references = [];
    const copiedBySourceId = new Map();
    mkdirSync(assetFilesRoot, { recursive: true, mode: 0o700 });
    const saveStagedImage = (image, role) => {
      let media;
      try { media = fileForStagedMedia(image, { root: stagedImagesRoot }); }
      catch { throw new Error("原参考图片已过期，无法保存为样片。"); }
      const record = assetLibrary.create({ name: media.fileName, mimeType: media.mimeType, size: media.buffer.length, shared: body?.shared === true, videoReference: true }, actor);
      saved.push(record);
      writeFileSync(join(assetFilesRoot, record.id), media.buffer, { mode: 0o600, flag: "wx" });
      references.push({ type: "image", ...(role ? { role } : {}), assetId: record.id, fileName: media.fileName });
    };
    if (task.input?.firstFrameImage) saveStagedImage(task.input.firstFrameImage, "first_frame");
    for (const image of task.input?.referenceImages || []) saveStagedImage(image);
    for (const reference of task.input?.references || []) {
      if (!reference.assetId) { references.push(reference); continue; }
      let copied = copiedBySourceId.get(reference.assetId);
      if (!copied) {
        const source = assetLibrary.get(reference.assetId, actor);
        if (!source || (reference.type === "image" && source.kind !== "image") || (reference.type === "video" && source.kind !== "video")) throw new Error("原参考素材已删除或无权访问，无法保存样片。");
        copied = assetLibrary.create({ name: source.name, mimeType: source.mimeType, size: source.size, width: source.width, height: source.height, durationSeconds: source.durationSeconds, shared: body?.shared === true, videoReference: true }, actor);
        saved.push(copied);
        copyFileSync(join(assetFilesRoot, source.id), join(assetFilesRoot, copied.id));
        copiedBySourceId.set(reference.assetId, copied);
      }
      references.push({ ...reference, assetId: copied.id });
    }
    const assetIds = [...new Set(saved.map((asset) => asset.id))];
    const template = videoTemplates.create({ name: body?.name, task, assetIds, references, shared: body?.shared === true }, actor);
    sendJson(res, 201, { template: publicVideoTemplate(template, actor) });
  } catch (error) {
    for (const asset of saved) { try { assetLibrary.remove(asset.id, actor); } catch { /* Keep original failure. */ } try { unlinkSync(join(assetFilesRoot, asset.id)); } catch { /* Already absent. */ } }
    sendJson(res, 400, { message: error instanceof Error ? error.message : "保存样片失败。" });
  }
}

async function handleVideoTemplateUpdate(req, res, id, actor) {
  try {
    const body = await readJsonBody(req);
    const current = videoTemplates.get(id, actor);
    if (!current) throw new Error("样片不存在或无权修改。");
    const updated = videoTemplates.update(id, body, actor);
    if (body?.shared !== undefined && body.shared !== current.shared) {
      for (const assetId of updated.assetIds) {
        const asset = assetLibrary.assets.find((item) => item.id === assetId);
        if (asset?.videoReference && (actor.role === "admin" || asset.accountId === actor.accountId)) assetLibrary.update(assetId, actor, { shared: updated.shared });
      }
    }
    sendJson(res, 200, { template: publicVideoTemplate(updated, actor) });
  } catch (error) {
    sendJson(res, 400, { message: error instanceof Error ? error.message : "更新样片失败。" });
  }
}

async function publishVideoUpload(path, metadata, actor) {
  if (metadata.kind === "video") return publishAsset(path, metadata, actor, true);
  const uploadId = taskId();
  const { mimeType, size, name:fileName } = metadata;
  const extension = { "image/png":"png", "image/jpeg":"jpg", "image/webp":"webp", "image/gif":"gif" }[mimeType];
  if (!extension) throw new Error("参考图片仅支持 JPG、PNG、WebP 和 GIF。");
  await inspectAssetFile(path, mimeType);
  const stagedPath = join(uploadId, "0." + extension);
  try {
    mkdirSync(join(stagedImagesRoot,uploadId), { recursive:true, mode:0o700 });
    renameSync(path, safeStagedPath(stagedPath, stagedImagesRoot));
    return registerStagedImage(actor, uploadId, { fileName, mimeType, size, stagedPath });
  } catch (error) {
    cleanupStagedImages(uploadId, {root:stagedImagesRoot});
    throw error;
  }
}

async function publishAsset(tempPath, metadata, actor, videoReference) {
  const mediaMetadata = await inspectAssetFile(tempPath, metadata.mimeType, { ffprobePath: ffprobePackage.path });
  mkdirSync(assetFilesRoot, { recursive:true, mode:0o700 });
  const created = assetLibrary.create({ ...metadata, ...mediaMetadata, ...(videoReference ? { videoReference: true } : {}) }, actor);
  try {
    renameSync(tempPath, join(assetFilesRoot, created.id));
    return { asset: publicAsset(created, actor) };
  } catch (error) {
    try { assetLibrary.remove(created.id, actor); } catch { /* Preserve the original error. */ }
    throw error;
  }
}

async function handleAssetUpload(req, res, actor, { videoReference = false } = {}) {
  let file;
  let tempPath;
  try {
    const url = new URL(req.url, "http://localhost");
    const metadata = validateAssetMetadata({ name: url.searchParams.get("name"), mimeType: req.headers["content-type"], size: req.headers["content-length"] });
    if (videoReference && !["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/quicktime"].includes(metadata.mimeType)) throw new Error("视频参考仅支持 JPG、PNG、WebP、GIF、MP4 或 MOV。");
    mkdirSync(assetFilesRoot, { recursive: true, mode: 0o700 });
    tempPath = join(assetFilesRoot, `upload-${randomBytes(16).toString("hex")}.tmp`);
    file = await openFile(tempPath, "wx", 0o600);
    let received = 0;
    for await (const chunk of req) {
      received += chunk.length;
      if (received > metadata.size) throw new Error("素材文件大小与声明不符。");
      await file.writeFile(chunk);
    }
    if (received !== metadata.size) throw new Error("素材上传不完整，请重试。");
    await file.close(); file = null;
    const result = await publishAsset(tempPath, metadata, actor, videoReference);
    tempPath = null;
    sendJson(res, 201, result);
  } catch (error) {
    if (file) await file.close().catch(() => undefined);
    if (tempPath) await unlinkFile(tempPath).catch(() => undefined);
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "素材上传失败。" });
  }
}

function handleAssetMedia(req, res, actor, asset) {
  sendMediaFile(req, res, join(assetFilesRoot, asset.id), asset.mimeType);
}

function handleProviderVideoImage(req, res) {
  const url = new URL(req.url, "http://localhost");
  const match = url.pathname.match(/^\/(?:workbench\/)?_provider\/video-images\/([\w-]{1,100})\/(0|[1-9]\d?)$/);
  const image = match && verifySignedVideoImage(taskStore.get(match[1]), Number(match[2]), url.searchParams.get("token"), { secret: sessionSecret() });
  if (!image) return sendJson(res, 404, { message: "图片链接无效或已过期。" });
  try {
    sendMediaFile(req, res, safeStagedPath(image.stagedPath, stagedImagesRoot), image.mimeType);
  } catch { sendJson(res, 404, { message: "图片不存在。" }); }
}

function handleProviderAssetMedia(req, res) {
  const url = new URL(req.url, "http://localhost");
  const id = url.pathname.match(/^\/(?:workbench\/)?_provider\/assets\/([a-f0-9]{32})$/)?.[1] || "";
  if (!id || !verifySignedAssetToken(id, url.searchParams.get("token"), { secret: sessionSecret() })) {
    sendJson(res, 404, { message: "素材链接无效或已过期。" }); return;
  }
  const asset = assetLibrary.assets.find((item) => item.id === id);
  if (!asset) { sendJson(res, 404, { message: "素材不存在或已删除。" }); return; }
  handleAssetMedia(req, res, null, asset);
}

async function handleLogin(req, res) {
  try {
    if (!sessionSecret()) {
      sendJson(res, 503, { message: "Authentication is not configured yet." });
      return;
    }
    const body = await readJsonBody(req);
    const username = String(body?.username || "").trim();
    const password = String(body?.password || "");
    const store = usersStore();
    const user = store.users.find((item) => item.username === username);
    if (!user || !passwordMatches(password, user.passwordHash)) {
      sendJson(res, 401, { message: "Invalid username or password." });
      return;
    }
    user.lastLoginAt = new Date().toISOString();
    writeUsersStore(store);
    const session = sessionForUser(user);
    sendJson(res, 200, { user: publicUser(user) }, { "set-cookie": cookieForSession(session, req) });
  } catch {
    sendJson(res, 400, { message: "Unable to sign in." });
  }
}

function handleCurrentUser(req, res) {
  const user = requireUser(req, res);
  if (user) sendJson(res, 200, { user: publicUser(user) });
}

function handleLogout(req, res) {
  if (!requireUser(req, res)) return;
  sendJson(res, 200, { ok: true }, { "set-cookie": clearSessionCookie(req) });
}

function handleUsersList(req, res) {
  if (!requireAdmin(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  const checks = taskStore.list().filter(task=>isVolcanoVideoTask(task) && task.submissionUncertain && !task.reviewClosedAt);
  const users = volcanoBindings.describe().map(user => ({
    volcanoPendingChecks: checks.filter(task=>task.accountId===user.accountId).map(({id,createdAt})=>({id,createdAt})),
    ...publicUser(user), volcanoAccountKeyConfigured: user.volcanoAccountKeyConfigured,
    volcanoAccountKeyProvider: user.volcanoAccountKeyProvider, volcanoBindingId: user.volcanoBindingId,
    volcanoKeyVerifiedAt: user.volcanoKeyVerifiedAt,
  }));
  sendJson(res, 200, { users });
}

function reviewVideoSubmission(req, res, accountId, taskId) {
  const actor = requireAdmin(req,res);
  if (!actor) return;
  const task = taskStore.get(taskId);
  if (!isVolcanoVideoTask(task) || task.accountId !== accountId) return sendJson(res,404,{message:"任务不存在。"});
  if (!task.submissionUncertain || task.status !== "error") return sendJson(res,409,{message:"任务状态已更新，请刷新。"});
  taskStore.patch(task.id, { reviewClosedAt: new Date().toISOString(), reviewedBy: actor.accountId });
  sendJson(res,200,{ok:true});
}

async function handleVolcanoAccountKeySave(req, res) {
  if (!requireAdmin(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  try {
    const username = decodeURIComponent(req.url.match(/^\/admin\/users\/([^/?]+)\/volcano-api-key$/)?.[1] || "");
    const body = await readJsonBody(req);
    sendJson(res, 200, await volcanoBindings.update(username, body));
  } catch (error) {
    sendJson(res, error.statusCode || 500, { message: error.statusCode ? error.message : "无法保存视频 Key，请联系服务器管理员。" });
  }
}

async function handleCreateUser(req, res) {
  if (!requireAdmin(req, res)) return;
  try {
    const body = await readJsonBody(req);
    const username = String(body?.username || "").trim();
    const password = String(body?.password || "");
    const role = body?.role === "admin" ? "admin" : "user";
    if (!/^[A-Za-z0-9_.-]{3,48}$/.test(username)) {
      sendJson(res, 400, { message: "Username must be 3-48 characters using letters, numbers, dot, dash, or underscore." });
      return;
    }
    if (password.length < 10) {
      sendJson(res, 400, { message: "Password must be at least 10 characters." });
      return;
    }
    const store = usersStore();
    if (store.users.some((item) => item.username.toLowerCase() === username.toLowerCase())) {
      sendJson(res, 409, { message: "That username already exists." });
      return;
    }
    const modules = body?.modules ?? [];
    if (!validateModuleSelection(modules)) return sendJson(res, 400, { message: "请选择有效的模块。" });
    const user = { username, accountId: randomBytes(16).toString("hex"), passwordHash: hashPassword(password), role, modules, volcanoVideoEnabled: role === "admin" || modules.includes("official-video"), createdAt: new Date().toISOString(), lastLoginAt: null };
    if (role !== "admin" && modules.includes("official-video") && body.volcanoCostAccess !== undefined) {
      if (!costAccessLevels.includes(body.volcanoCostAccess)) return sendJson(res, 400, {message:"费用权限无效。"});
      user.volcanoCostAccess = body.volcanoCostAccess;
    }
    store.users.push(user);
    writeUsersStore(store);
    sendJson(res, 201, { user: publicUser(user) });
  } catch {
    sendJson(res, 400, { message: "Unable to create user." });
  }
}

function handleDeleteUser(req, res) {
  const actor = requireAdmin(req, res);
  if (!actor) return;
  const match = req.url.match(/^\/admin\/users\/([^/?]+)/);
  const username = match ? decodeURIComponent(match[1]) : "";
  const store = usersStore();
  const target = store.users.find((item) => item.username === username);
  if (!target) {
    sendJson(res, 404, { message: "User not found." });
    return;
  }
  if (target.username === actor.username) {
    sendJson(res, 400, { message: "You cannot delete your own account." });
    return;
  }
  if (target.role === "admin" && store.users.filter((item) => item.role === "admin").length <= 1) {
    sendJson(res, 400, { message: "At least one administrator must remain." });
    return;
  }
  if (busyVideoAccount(target.accountId)) return sendJson(res, 409, { message: "该账号仍有视频任务在执行或等待恢复。" });
  store.users = store.users.filter((item) => item.username !== username);
  writeUsersStore(store);
  sendJson(res, 200, { ok: true });
}

async function handleVolcanoVideoAccessUpdate(req, res) {
  if (!requireAdmin(req, res)) return;
  const username = decodeURIComponent(req.url.match(/^\/admin\/users\/([^/?]+)\/volcano-video-access$/)?.[1] || "");
  const store = usersStore();
  const target = store.users.find((user) => user.username === username);
  if (!target) {
    sendJson(res, 404, { message: "用户不存在。" });
    return;
  }
  if (target.role === "admin") {
    sendJson(res, 409, { message: "管理员默认拥有火山官方视频权限。" });
    return;
  }
  try {
    const body = await readJsonBody(req);
    if (typeof body?.enabled !== "boolean") {
      sendJson(res, 400, { message: "请提供 enabled 布尔值。" });
      return;
    }
    const updated = withVolcanoVideoAccess(target, body.enabled);
    if (!body.enabled) delete updated.volcanoCostAccess;
    store.users = store.users.map((user) => user.username === target.username ? updated : user);
    writeUsersStore(store);
    sendJson(res, 200, { user: publicUser(updated) });
  } catch {
    sendJson(res, 400, { message: "无法更新火山官方视频权限。" });
  }
}

async function handleModuleAccessUpdate(req, res) {
  if (!requireAdmin(req, res)) return;
  const username = decodeURIComponent(req.url.match(/^\/admin\/users\/([^/?]+)\/modules$/)?.[1] || "");
  try {
    const body = await readJsonBody(req);
    if (!validateModuleSelection(body?.modules)) return sendJson(res, 400, { message: "模块权限列表无效。" });
    const store = usersStore();
    const target = store.users.find((user) => user.username === username);
    if (!target) return sendJson(res, 404, { message: "用户不存在。" });
    if (target.role === "admin") return sendJson(res, 409, { message: "管理员默认拥有所有模块权限。" });
    const updated = { ...target, modules: body.modules, volcanoVideoEnabled: body.modules.includes("official-video") };
    if (!updated.volcanoVideoEnabled) delete updated.volcanoCostAccess;
    store.users = store.users.map((user) => user.username === username ? updated : user);
    writeUsersStore(store);
    sendJson(res, 200, { user: publicUser(updated) });
  } catch {
    sendJson(res, 400, { message: "无法更新模块权限。" });
  }
}

async function updateCostAccess(req, res, accountId) {
  if (!requireAdmin(req,res)) return;
  try {
    const {access} = await readJsonBody(req);
    if (!costAccessLevels.includes(access)) return sendJson(res,400,{message:"费用权限无效。"});
    const store=usersStore();
    const user=store.users.find(item=>item.accountId===accountId);
    if (!user) return sendJson(res,404,{message:"账号不存在。"});
    if (user.role!=="user" || !canUseVolcanoVideo(user)) return sendJson(res,409,{message:"仅可配置已开通火山视频的普通账号。"});
    user.volcanoCostAccess=access;
    writeUsersStore(store);
    sendJson(res,200,{user:publicUser(user)});
  } catch {
    sendJson(res,400,{message:"无法保存火山费用权限。"});
  }
}

function costReportFor(actor, scope, month, users) {
  return volcanoReport({
    actor, scope, month, users,
    entries:usageLedger.videoEntries(scope==="self" ? actor.accountId : null),
    getTask:id=>taskStore.get(id),
  });
}

async function saveVolcanoCostRemark(req, res) {
  const actor = requireVolcanoVideoUser(req, res);
  if (!actor) return;
  if (!costScopeAllowed(actor, "team")) return sendJson(res, 403, {message:"没有团队费用查看权限。"});
  try {
    const { accountId, remark, month } = await readJsonBody(req) ?? {};
    if (typeof accountId !== "string" || typeof remark !== "string" || remark.length > 32 ||
        /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(remark)) {
      return sendJson(res, 400, {message:"请输入 32 个字符以内的单行备注。"});
    }
    const store = usersStore();
    const viewer = store.users.find(user => user.accountId === actor.accountId);
    if (!costScopeAllowed(viewer, "team")) return sendJson(res, 403, {message:"团队费用权限已变更。"});
    // Include historical rows, but only for accounts visible in this month's report.
    const report = costReportFor(viewer, "team", month, store.users);
    if (!report.accounts.some(row => row.accountId === accountId)) return sendJson(res, 404, {message:"未找到对应的费用账号。"});
    const value = remark.trim();
    if (value) viewer.volcanoCostRemarks = { ...viewer.volcanoCostRemarks, [accountId]:value };
    else if (viewer.volcanoCostRemarks) delete viewer.volcanoCostRemarks[accountId];
    writeUsersStore(store);
    sendJson(res, 200, {accountId, remark:value});
  } catch {
    sendJson(res, 400, {message:"未能保存备注，请刷新页面后重试。"});
  }
}

function handleVolcanoCosts(req,res) {
  const actor=requireVolcanoVideoUser(req,res);
  if (!actor) return;
  res.setHeader("Cache-Control","private, no-store");
  const query=new URL(req.url,"http://localhost").searchParams;
  const scope=query.get("scope") ?? "self";
  if (!costScopeAllowed(actor,scope)) return sendJson(res,403,{message:"没有此范围的费用查看权限。"});
  try {
    const report=costReportFor(actor,scope,query.get("month") ?? undefined,scope==="team" ? usersStore().users : [actor]);
    if (actor.role==="admin") report.deductionsConfigured=deductionsConfigured();
    sendJson(res,200,{report});
  } catch {
    sendJson(res,400,{message:"暂时无法统计火山费用，请检查查询月份。"});
  }
}

let checkingDeductions=false;
async function reconcileVolcanoCosts(req,res) {
  if (!requireAdmin(req,res)) return;
  res.setHeader("Cache-Control","private, no-store");
  if (!deductionsConfigured()) return sendJson(res,503,{message:"服务器未配置移动云 OpenAPI 凭据。"});
  if (checkingDeductions) return sendJson(res,409,{message:"正在核对资源包，请稍后再试。"});
  checkingDeductions=true;
  try {
    const {month,model}=await readJsonBody(req);
    const result=await readDeductions({month,model,tasks:taskStore.list()});
    sendJson(res,200,{result});
  } catch {
    sendJson(res,502,{message:"未能获取完整扣减记录，请检查月份、模型和移动云 OpenAPI 权限。"});
  } finally { checkingDeductions=false; }
}

function currentUsageSummary(range = null, module = "all") {
  const sync = usageSynchronizer.status();
  const { trackingStartedAt, lastSyncedAt, entries } = usageLedger.snapshot();
  return {
    ...summarizeUsage({
      trackingStartedAt,
      lastSyncedAt,
      pendingSyncCount: sync.pendingSyncCount,
      users: usersWithMcpService(mcpConfig, usersStore().users),
      entries,
      range,
      module,
    }),
    sync,
  };
}

function handleUsageGet(req, res) {
  if (!requireAdmin(req, res)) return;
  try {
    const url = new URL(req.url, "http://localhost");
    const range = normalizeUsageRange({ from: url.searchParams.get("from"), to: url.searchParams.get("to"), groupBy: url.searchParams.get("groupBy") });
    const module = normalizeUsageModule(url.searchParams.get("module"));
    sendJson(res, 200, usageResponse(currentUsageSummary(range, module)));
  } catch (error) {
    sendJson(res, 400, { message: error instanceof Error ? error.message : "时间范围无效。" });
  }
}

async function handleProductSuiteCreate(req, res, owner) {
  try {
    const input = await readJsonBody(req);
    const { suite, task } = createProductSuiteTask(input, owner);
    taskScheduler.enqueue(task);
    sendJson(res, 201, { suite: publicSuiteResult(suite) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "无法创建商品套图任务。" });
  }
}

function handleProductSuitePromptSetList(res, actor) {
  const promptSets = productSuitePromptSetStore.list()
    .sort((a, b) => String(a.name).localeCompare(String(b.name)))
    .map((promptSet) => productSuitePromptSetView(promptSet, actor));
  sendJson(res, 200, { promptSets });
}

async function handleProductSuitePromptSetCreate(req, res, actor) {
  try {
    const body = await readJsonBody(req);
    const promptSet = productSuitePromptSetStore.create(body, ownerIdentity(actor));
    sendJson(res, 201, { promptSet: productSuitePromptSetView(promptSet, actor) });
  } catch (error) {
    const statusCode = /同名/.test(error instanceof Error ? error.message : "") ? 409 : Number(error?.statusCode || 400);
    sendJson(res, statusCode, { message: error instanceof Error ? error.message : "无法保存提示词版本。" });
  }
}

async function handleProductSuitePromptSetUpdate(req, res, actor) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/product-suite-prompt-sets\/([^/?]+)$/)?.[1] || "");
  const current = productSuitePromptSetStore.get(id);
  if (!current) return sendJson(res, 404, { message: "提示词版本不存在。" });
  if (!canManageProductSuitePromptSet(current, actor)) return sendJson(res, 403, { message: "只能修改自己创建的提示词版本；管理员可以管理所有版本。" });
  try {
    const changes = await readJsonBody(req);
    const promptSet = productSuitePromptSetStore.update(id, changes);
    sendJson(res, 200, { promptSet: productSuitePromptSetView(promptSet, actor) });
  } catch (error) {
    const statusCode = /同名/.test(error instanceof Error ? error.message : "") ? 409 : Number(error?.statusCode || 400);
    sendJson(res, statusCode, { message: error instanceof Error ? error.message : "无法更新提示词版本。" });
  }
}

function handleProductSuitePromptSetDelete(req, res, actor) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/product-suite-prompt-sets\/([^/?]+)$/)?.[1] || "");
  const current = productSuitePromptSetStore.get(id);
  if (!current) return sendJson(res, 404, { message: "提示词版本不存在。" });
  if (!canManageProductSuitePromptSet(current, actor)) return sendJson(res, 403, { message: "只能删除自己创建的提示词版本；管理员可以管理所有版本。" });
  productSuitePromptSetStore.remove(id);
  sendJson(res, 200, { ok: true });
}

async function handleProductSuitePromptPreview(req, res) {
  try {
    const body = await readJsonBody(req);
    const input = body?.input && typeof body.input === "object" ? body.input : {};
    const normalized = normalizeProductSuiteInput({ ...input, prompts: {} });
    const selection = resolveProductSuitePromptSelection({
      store: productSuitePromptSetStore,
      input: { ...input, promptSetId: body?.promptSetId || input.promptSetId, prompts: {} },
      defaultPrompts: buildProductSuitePrompts({ ...normalized, prompts: {} }),
      values: productSuitePromptValues(normalized),
      enforceBackground: false,
    });
    sendJson(res, 200, { ...selection });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "无法预览提示词。" });
  }
}

async function handleProductSuiteRecoverBackground(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/product-suites\/([^/?]+)\/recover-background$/)?.[1] || "");
  const suite = productSuiteStore.get(id);
  if (!suite || !suiteOwnerMatches(suite, owner)) return sendJson(res, 404, { message: "商品套图任务不存在。" });
  const productUrl = suite.productImageUrl || cutoutResultUrlForSuite(id, taskStore.list());
  if (!canRecoverProductSuiteBackground(suite, productUrl)) {
    return sendJson(res, 409, { message: "当前套图没有可恢复的抠图结果，请重新创建套图任务。" });
  }

  const stagingId = taskId();
  try {
    const body = await readJsonBody(req);
    const backgroundImage = stageImagesLocally([body?.backgroundImage], {
      taskId: stagingId,
      root: stagedImagesRoot,
      maxBytes: maxImportedImageBytes,
    })[0];
    const updated = productSuiteStore.patch(id, {
      status: "queued",
      error: "",
      productImageUrl: productUrl,
      backgroundImage,
      backgroundUrl: "",
    });
    const task = taskStore.create({ id: taskId(), owner: owner.username, accountId: owner.accountId, kind: "suite", suiteId: id, status: "queued", results: [], error: "" });
    taskScheduler.enqueue(task);
    sendJson(res, 201, { suite: publicSuiteResult(updated) });
  } catch (error) {
    cleanupStagedImages(stagingId, { root: stagedImagesRoot });
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "背景补传失败。" });
  }
}

function handleProductSuiteList(res, owner) {
  sendJson(res, 200, { suites: productSuiteStore.forOwner(owner).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map(publicSuiteResult) });
}

function handleProductSuiteGet(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/product-suites\/([^/?]+)$/)?.[1] || "");
  const suite = productSuiteStore.get(id);
  if (!suite || !suiteOwnerMatches(suite, owner)) return sendJson(res, 404, { message: "Product suite not found." });
  sendJson(res, 200, { suite: publicSuiteResult(suite) });
}

async function handleProductSuitePatch(req, res, owner) {
  try {
    const id = decodeURIComponent(req.url.match(/^\/workbench\/product-suites\/([^/?]+)$/)?.[1] || "");
    const body = await readJsonBody(req);
    const suite = productSuiteStore.get(id);
    if (!suite || !suiteOwnerMatches(suite, owner)) return sendJson(res, 404, { message: "Product suite not found." });
    const prompts = body?.prompts && typeof body.prompts === "object" ? body.prompts : {};
    const allowed = new Set(PRODUCT_SUITE_SLOTS.map((slot) => slot.slot));
    const items = suite.items.map((item) => allowed.has(item.slot) && typeof prompts[item.slot] === "string" ? { ...item, prompt: prompts[item.slot].trim().slice(0, MAX_PRODUCT_SUITE_PROMPT_LENGTH) } : item);
    const updated = productSuiteStore.patch(id, { items, input: { ...suite.input, prompts: Object.fromEntries(items.map((item) => [item.slot, item.prompt])) } });
    sendJson(res, 200, { suite: publicSuiteResult(updated) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "Unable to update product suite." });
  }
}

function suiteBusy(id) {
  return taskStore.list().some(t => t.suiteId === id && t.kind === "suite" && ["queued","running"].includes(t.status));
}

function handleProductSuiteRetry(req, res, owner) {
  const match = req.url.match(/^\/workbench\/product-suites\/([^/]+)\/retry\/([^/?]+)/);
  const id = decodeURIComponent(match?.[1] || "");
  const slot = decodeURIComponent(match?.[2] || "");
  const suite = productSuiteStore.get(id);
  if (!suite || !suiteOwnerMatches(suite, owner)) return sendJson(res, 404, { message: "商品套图任务不存在。" });
  if (!PRODUCT_SUITE_SLOTS.some((item) => item.slot === slot)) return sendJson(res, 400, { message: "无效的商品套图画面。" });
  if (suiteBusy(id)) return sendJson(res, 409, { message: "该套图已有任务在运行，请稍后再试。" });
  const retrySlots = slot === "model-front" ? ["model-front", "model-angle", "model-back"] : [slot];
  for (const retrySlot of retrySlots) productSuiteStore.patchItem(id, retrySlot, { status: "queued", resultUrl: "", error: "" });
  if (slot === "model-front" && suite.modelReferenceImage) {
    productSuiteStore.patch(id, { modelReferenceAnalysis: null, modelReferenceAnalysisStatus: "queued", modelReferenceAnalysisUsage: null, input: { ...suite.input, modelReferenceAnalysis: null } });
  }
  const task = taskStore.create({ id: taskId(), owner: owner.username, accountId: owner.accountId, kind: "suite", suiteId: id, suiteRetrySlot: slot, status: "queued", results: [], error: "" });
  productSuiteStore.patch(id, { status: "queued" });
  taskScheduler.enqueue(task);
  sendJson(res, 201, { suite: publicSuiteResult(productSuiteStore.get(id)) });
}

async function handleProductSuiteDownload(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/product-suites\/([^/]+)\/download\.zip/)?.[1] || "");
  const suite = productSuiteStore.get(id);
  if (!suite || !suiteOwnerMatches(suite, owner)) return sendJson(res, 404, { message: "商品套图任务不存在。" });
  const entries = PRODUCT_SUITE_SLOTS.map((slot) => ({ name: slot.fileName, url: suite.items.find((item) => item.slot === slot.slot)?.resultUrl })).filter((entry) => entry.url);
  if (entries.length === 0) return sendJson(res, 409, { message: "还没有可下载的套图结果。" });
  try {
    const archive = await createZipArchive(entries);
    res.writeHead(200, { "content-type": "application/zip", "content-disposition": `attachment; filename="product-detail-suite-${id}.zip"`, "content-length": archive.length });
    res.end(archive);
  } catch (error) {
    sendJson(res, 502, { message: error instanceof Error ? error.message : "套图下载失败。" });
  }
}

async function handleMcpUploadPut(req, res) {
  const owner = authenticateMcpRequest(req.headers, mcpConfig);
  if (!owner) {
    sendJson(res, 401, { message: "MCP authorization required." });
    return;
  }
  const id = decodeURIComponent(req.url.match(/^\/mcp\/uploads\/([^/?]+)/)?.[1] || "");
  const record = mcpUploadStore.get(id);
  const uploadToken = Array.isArray(req.headers["x-upload-token"]) ? req.headers["x-upload-token"][0] : req.headers["x-upload-token"];
  const contentType = String(req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
  if (!record || record.accountId !== owner.accountId || record.owner !== owner.username || record.status !== "pending" || Date.parse(record.expiresAt || "") <= Date.now() || !uploadTokenMatches(record, uploadToken) || (contentType && contentType !== record.mimeType)) {
    sendJson(res, 404, { message: "上传票据不存在、已过期或不可用。" });
    return;
  }
  try {
    await writeUploadBody(req, record, { root: mcpUploadsRoot });
    const ready = markUploadReady(mcpUploadStore, record, { root: mcpUploadsRoot });
    sendJson(res, 201, { upload: publicUpload(ready, owner) });
  } catch (error) {
    sendJson(res, Number(error?.statusCode || 400), { message: error instanceof Error ? error.message : "媒体上传失败。" });
  }
}

async function handleMcpDownload(req, res) {
  const owner = authenticateMcpRequest(req.headers, mcpConfig);
  if (!owner) {
    sendJson(res, 401, { message: "MCP authorization required." });
    return;
  }
  const match = req.url.match(/^\/mcp\/downloads\/(task|suite)\/([^/?]+)/);
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const claims = verifyDownloadToken(mcpConfig.token, url.searchParams.get("token"));
  if (!match || !claims || claims.accountId !== owner.accountId || claims.kind !== match[1] || claims.id !== decodeURIComponent(match[2])) {
    sendJson(res, 404, { message: "下载地址不存在或已过期。" });
    return;
  }
  if (claims.kind === "suite") {
    const suite = productSuiteStore.get(claims.id);
    if (!suite || !suiteOwnerMatches(suite, owner)) return sendJson(res, 404, { message: "商品套图任务不存在。" });
    const entries = PRODUCT_SUITE_SLOTS.map((slot) => ({ name: slot.fileName, url: suite.items.find((item) => item.slot === slot.slot)?.resultUrl })).filter((entry) => entry.url);
    if (!entries.length) return sendJson(res, 409, { message: "还没有可下载的套图结果。" });
    try {
      const archive = await createZipArchive(entries);
      res.writeHead(200, { "content-type": "application/zip", "content-disposition": `attachment; filename="product-detail-suite-${suite.id}.zip"`, "content-length": archive.length });
      res.end(archive);
    } catch (error) {
      sendJson(res, 502, { message: error instanceof Error ? error.message : "套图下载失败。" });
    }
    return;
  }
  const task = taskStore.get(claims.id);
  if (!task || !ownsTask(task, owner)) return sendJson(res, 404, { message: "任务不存在。" });
  const urls = (task.results || []).map((result) => result.url).filter(Boolean);
  if (!urls.length) return sendJson(res, 409, { message: "还没有可下载的任务结果。" });
  if (urls.length === 1) {
    res.writeHead(302, { location: urls[0], "cache-control": "private, max-age=60" });
    res.end();
    return;
  }
  try {
    const archive = await createZipArchive(urls.map((url, index) => ({ name: `result-${index + 1}.png`, url })));
    res.writeHead(200, { "content-type": "application/zip", "content-disposition": `attachment; filename="task-${task.id}.zip"`, "content-length": archive.length });
    res.end(archive);
  } catch (error) {
    sendJson(res, 502, { message: error instanceof Error ? error.message : "任务下载失败。" });
  }
}

function handleProductSuiteDelete(req, res, owner) {
  const id = decodeURIComponent(req.url.match(/^\/workbench\/product-suites\/([^/?]+)/)?.[1] || "");
  const suite = productSuiteStore.get(id);
  if (!suite || !suiteOwnerMatches(suite, owner)) return sendJson(res, 404, { message: "商品套图任务不存在。" });
  productSuiteStore.remove(id);
  for (const task of taskStore.list().filter((item) => item.suiteId === id)) taskStore.remove(task.id);
  cleanupStagedMediaReferences([...(Array.isArray(suite.sourceImages) ? suite.sourceImages : [suite.sourceImage]), suite.backgroundImage, suite.modelReferenceImage]);
  sendJson(res, 200, { ok: true });
}

function handleUsageSync(req, res) {
  if (!requireAdmin(req, res)) return;
  void usageSynchronizer.sync({ force: true }).catch(() => undefined);
  sendJson(res, 202, { accepted: true, sync: usageSynchronizer.status() });
}

function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const requested = decodeURIComponent(url.pathname);
  const safePath = normalize(requested).replace(/^(\.\.[/\\])+/, "");
  let filePath = join(root, safePath);

  if (!filePath.startsWith(root)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    filePath = join(filePath, "index.html");
  }

  if (!existsSync(filePath)) {
    if (extname(requested) || requested.startsWith("/assets/")) return sendText(res, 404, "Not found");
    filePath = join(root, "index.html");
  }

  if (!existsSync(filePath)) {
    sendText(res, 500, "dist/index.html not found. Run npm run build first.");
    return;
  }

  const ext = extname(filePath).toLowerCase();
  res.writeHead(200, {
    "content-type": mimeTypes[ext] || "application/octet-stream",
    "cache-control": ext === ".html" ? "no-cache" : "public, max-age=3600",
  });
  createReadStream(filePath).pipe(res);
}

const httpServer = createServer((req, res) => {
  if (/^\/(?:auth|workbench|admin|wavespeed)\//.test(req.url || "")) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Vary", "Cookie, X-Workbench-Account");
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "access-control-allow-headers": "authorization,content-type,x-upload-token",
    });
    res.end();
    return;
  }

  if (["GET", "HEAD"].includes(req.method) && /^\/(?:workbench\/)?_provider\/video-images\//.test(req.url)) {
    handleProviderVideoImage(req, res);
    return;
  }

  if (["GET", "HEAD"].includes(req.method) && (req.url?.startsWith("/_provider/assets/") || req.url?.startsWith("/workbench/_provider/assets/"))) {
    handleProviderAssetMedia(req, res);
    return;
  }

  if (req.url === "/mcp" && ["GET", "POST", "DELETE"].includes(req.method)) {
    void handleMcpHttpRequest(req, res, {
      config: mcpConfig,
      createServer: (owner) => createMcpServer({ operations: createMcpOperationsFor(owner) }),
    });
    return;
  }

  if (req.url?.match(/^\/mcp\/uploads\/[^/?]+$/) && req.method === "PUT") {
    void handleMcpUploadPut(req, res);
    return;
  }

  if (req.url?.match(/^\/mcp\/downloads\/(task|suite)\/[^/?]+/) && req.method === "GET") {
    void handleMcpDownload(req, res);
    return;
  }

  if (req.url?.startsWith("/auth/login") && req.method === "POST") {
    void handleLogin(req, res);
    return;
  }

  if (req.url?.startsWith("/auth/me") && req.method === "GET") {
    handleCurrentUser(req, res);
    return;
  }

  if (req.url?.startsWith("/auth/logout") && req.method === "POST") {
    handleLogout(req, res);
    return;
  }

  const costUpdate=req.url?.match(/^\/admin\/users\/([a-zA-Z0-9_-]+)\/volcano-cost-access$/);
  if (costUpdate && req.method==="PATCH") {
    void updateCostAccess(req,res,costUpdate[1]);
    return;
  }
  if (req.url?.match(/^\/workbench\/volcano-video\/costs(?:\?[^#]*)?$/) && req.method==="GET") {
    handleVolcanoCosts(req,res);
    return;
  }
  if (req.url==="/workbench/volcano-video/costs/remarks" && req.method==="PATCH") {
    void saveVolcanoCostRemark(req,res);
    return;
  }
  if (req.url==="/workbench/volcano-video/costs/reconcile" && req.method==="POST") {
    void reconcileVolcanoCosts(req,res);
    return;
  }
  if (req.url?.startsWith("/admin/usage?") && req.method === "GET") {
    handleUsageGet(req, res);
    return;
  }

  if (req.url === "/admin/usage" && req.method === "GET") {
    handleUsageGet(req, res);
    return;
  }

  if (req.url === "/admin/usage/sync" && req.method === "POST") {
    handleUsageSync(req, res);
    return;
  }

  const review = req.url?.match(/^\/admin\/users\/([a-zA-Z0-9_-]+)\/volcano-submissions\/([a-zA-Z0-9_-]+)\/review$/);
  if (req.method === "POST" && review) {
    reviewVideoSubmission(req, res, review[1], review[2]);
    return;
  }

  if (req.url?.startsWith("/admin/users") && req.method === "GET") {
    handleUsersList(req, res);
    return;
  }

  if (req.url === "/admin/users" && req.method === "POST") {
    void handleCreateUser(req, res);
    return;
  }

  if (req.url?.match(/^\/admin\/users\/[^/?]+\/volcano-video-access$/) && req.method === "PATCH") {
    void handleVolcanoVideoAccessUpdate(req, res);
    return;
  }

  if (req.url?.match(/^\/admin\/users\/[^/?]+\/volcano-api-key$/) && req.method === "PATCH") {
    void handleVolcanoAccountKeySave(req, res);
    return;
  }

  if (req.url?.match(/^\/admin\/users\/[^/?]+\/modules$/) && req.method === "PATCH") {
    void handleModuleAccessUpdate(req, res);
    return;
  }

  const moduleForRoute = req.url?.startsWith("/workbench/product-suite") ? "suite" : req.url?.startsWith("/workbench/video-remixes") ? "remix" : null;
  if (moduleForRoute) {
    const user = requireUser(req, res);
    if (!user) return;
    if (!canUseModule(user, moduleForRoute)) { sendJson(res, 403, { message: "你没有此模块的使用权限。" }); return; }
  }

  if (req.url?.startsWith("/admin/users/") && req.method === "DELETE") {
    handleDeleteUser(req, res);
    return;
  }

  if (req.url?.match(/^\/workbench\/assets(?:\/[^/?]+(?:\/media)?)?(?:\?[^#]*)?$/)) {
    const user = requireUser(req, res);
    if (!user) return;
    if (!canUseModule(user, "assets")) { sendJson(res, 403, { message: "你没有素材库的使用权限。" }); return; }
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname === "/workbench/assets" && req.method === "GET") {
      sendJson(res, 200, { assets: assetLibrary.list(user).map((asset) => publicAsset(asset, user)) }); return;
    }
    if (pathname === "/workbench/assets" && req.method === "POST") { void handleAssetUpload(req, res, user); return; }
    const match = pathname.match(/^\/workbench\/assets\/([a-f0-9]{32})(\/media)?$/);
    if (!match) { sendJson(res, 404, { message: "素材不存在。" }); return; }
    const asset = assetLibrary.get(match[1], user);
    if (!asset) { sendJson(res, 404, { message: "素材不存在。" }); return; }
    if (match[2] && ["GET", "HEAD"].includes(req.method)) { handleAssetMedia(req, res, user, asset); return; }
    if (!match[2] && req.method === "PATCH") {
      void readJsonBody(req).then((body) => sendJson(res, 200, { asset: publicAsset(assetLibrary.update(asset.id, user, body), user) })).catch((error) => sendJson(res, 400, { message: error instanceof Error ? error.message : "素材更新失败。" })); return;
    }
    if (!match[2] && req.method === "DELETE") {
      try { assetLibrary.remove(asset.id, user); unlinkSync(join(assetFilesRoot, asset.id)); sendJson(res, 200, { ok: true }); }
      catch (error) { sendJson(res, 400, { message: error instanceof Error ? error.message : "素材删除失败。" }); }
      return;
    }
    sendJson(res, 405, { message: "不支持的操作。" }); return;
  }

  const upload = req.url?.match(/^\/workbench\/volcano-video\/uploads\/([a-f0-9-]{36})(?:\?[^#]*)?$/);
  if (upload && (req.method === "PUT" || req.method === "GET")) {
    const user = requireVolcanoVideoUser(req, res);
    if (!user) return;
    if (!req.headers["x-workbench-account"]) return sendJson(res, 412, {message:"请刷新页面后重新上传。"});
    const check = req.method === "GET";
    const operation = check ? videoUploads.status : videoUploads.receive;
    void operation(req, user, upload[1]).then(result => {
      if (!res.destroyed) sendJson(res, !check && (result.asset || result.media) ? 201 : 200, result);
    }).catch(error => {
      if (res.destroyed) return;
      if (error.code) return sendJson(res, 503, {message:"服务器暂时无法保存上传分段。"});
      sendJson(res, error.statusCode || 400, {message:error.message || "上传失败，请重试。"});
    });
    return;
  }

  if (req.url?.match(/^\/workbench\/volcano-video\/references(?:\?[^#]*)?$/)) {
    const user = requireVolcanoVideoUser(req, res);
    if (!user) return;
    if (req.method === "GET") {
      const assets = assetLibrary.list(user).filter((asset) => asset.videoReference || canUseModule(user, "assets"));
      sendJson(res, 200, { assets: assets.map((asset) => publicAsset(asset, user)) }); return;
    }
    if (req.method === "POST") { void handleAssetUpload(req, res, user, { videoReference: true }); return; }
    sendJson(res, 405, { message: "不支持的操作。" }); return;
  }

  if (req.url?.match(/^\/workbench\/volcano-video\/references\/[a-f0-9]{32}\/media(?:\?[^#]*)?$/) && ["GET", "HEAD"].includes(req.method)) {
    const user = requireVolcanoVideoUser(req, res);
    if (!user) return;
    const id = new URL(req.url, "http://localhost").pathname.match(/^\/workbench\/volcano-video\/references\/([a-f0-9]{32})\/media$/)?.[1];
    const asset = id && assetLibrary.get(id, user);
    if (!asset || (!asset.videoReference && !canUseModule(user, "assets"))) { sendJson(res, 404, { message: "参考素材不存在或无权访问。" }); return; }
    handleAssetMedia(req, res, user, asset); return;
  }

  if (req.url?.startsWith("/wavespeed/generate") && req.method === "POST") {
    const user = requireUser(req, res);
    if (!user) return;
    if (!canUseModule(user, "image")) { sendJson(res, 403, { message: "你没有图片创作权限。" }); return; }
    void handleGenerate(req, res);
    return;
  }

  if (req.url?.startsWith("/wavespeed/import-image") && req.method === "POST") {
    const user = requireUser(req, res);
    if (!user) return;
    if (!canUseModule(user, "print")) { sendJson(res, 403, { message: "你没有印花提取权限。" }); return; }
    void handleImportImage(req, res);
    return;
  }

  if (req.url === "/wavespeed/upload-media" && req.method === "POST") {
    const user = requireUser(req, res);
    if (!user) return;
    if (!canUseModule(user, "video")) { sendJson(res, 403, { message: "你没有视频创作权限。" }); return; }
    void handleUploadMedia(req, res);
    return;
  }

  if (req.url === "/workbench/volcano-video/capabilities" && req.method === "GET") {
    handleVolcanoVideoCapabilities(req, res);
    return;
  }

  if (req.url?.match(/^\/workbench\/volcano-video\/canvases\/[a-f0-9]{32}\/exports(?:\/[a-f0-9]{32}(?:\/media)?)?(?:\?[^#]*)?$/)) {
    const user = requireVolcanoVideoUser(req, res);
    if (!user) return;
    const pathname = new URL(req.url, "http://localhost").pathname;
    const canvasId = pathname.match(/^\/workbench\/volcano-video\/canvases\/([a-f0-9]{32})\/exports/)?.[1];
    const exportId = pathname.match(/\/exports\/([a-f0-9]{32})(?:\/media)?$/)?.[1];
    if (req.method === "POST" && !exportId) { handleCanvasExportCreate(res, canvasId, user); return; }
    const canvas = videoCanvases.get(canvasId, user);
    if (!exportId && canvas && req.method === "GET") {
      const jobs = [...videoCanvasExportJobs.values()].filter(job=>job.canvasId===canvasId && job.accountId===user.accountId);
      return sendJson(res,200,{exports:jobs.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).map(publicCanvasExport)});
    }
    const job = exportId && videoCanvasExportJobs.get(exportId);
    if (job?.expiresAt && Date.parse(job.expiresAt)<=Date.now()) return sendJson(res,404,{message:"导出已过期。"});
    if (!canvas || !job || job.canvasId !== canvasId || job.accountId !== user.accountId) { sendJson(res, 404, { message: "导出任务不存在。" }); return; }
    if (pathname.endsWith("/media") && ["GET", "HEAD"].includes(req.method)) {
      if (job.status !== "done") { sendJson(res, 409, { message: "视频还未导出完成。" }); return; }
      const download = new URL(req.url, "http://localhost").searchParams.get("download") === "1";
      void sendMediaFile(req, res, join(videoCanvasExportsRoot, `${canvasId}-${exportId}.mp4`), "video/mp4",
        download ? `video-canvas-${exportId}.mp4` : null);
      return;
    }
    if (req.method === "GET") { sendJson(res, 200, { export: publicCanvasExport(job) }); return; }
    sendJson(res, 405, { message: "不支持的操作。" }); return;
  }

  if (req.url?.match(/^\/workbench\/volcano-video\/canvases(?:\/[a-f0-9]{32})?$/)) {
    const user = requireVolcanoVideoUser(req, res);
    if (!user) return;
    const id = req.url.match(/\/canvases\/([a-f0-9]{32})$/)?.[1];
    if (!id && req.method === "GET") { sendJson(res, 200, { canvases: videoCanvases.list(user) }); return; }
    if (!id && req.method === "POST") {
      void readJsonBody(req).then((body) => sendJson(res, 201, { canvas: videoCanvases.create(body?.name, user) })).catch((error) => sendJson(res, 400, { message: error instanceof Error ? error.message : "创建画布失败。" })); return;
    }
    const canvas = id && videoCanvases.get(id, user);
    if (!canvas) { sendJson(res, 404, { message: "画布不存在。" }); return; }
    if (req.method === "GET") { sendJson(res, 200, { canvas }); return; }
    if (req.method === "PATCH") {
      void readJsonBody(req).then((body) => {
        const changes = {
          ...(body?.name === undefined ? {} : { name: body.name }),
          ...(body?.graph === undefined ? {} : { graph: validateCanvasReferences(body.graph, user) }),
          ...(body?.clips === undefined ? {} : { clips: validateCanvasClipReferences(body.clips, user) }),
          ...(body?.aspectRatio === undefined ? {} : { aspectRatio: body.aspectRatio }),
        };
        sendJson(res, 200, { canvas: videoCanvases.update(id, user, changes) });
      }).catch((error) => sendJson(res, 400, { message: error instanceof Error ? error.message : "保存画布失败。" })); return;
    }
    if (req.method === "DELETE") {
      if ([...videoCanvasExportJobs.values()].some((job) => job.canvasId === id && job.accountId === user.accountId && ["queued", "running"].includes(job.status))) { sendJson(res, 409, { message: "画布正在导出，完成后再删除。" }); return; }
      try {
        videoCanvases.remove(id, user);
        if (existsSync(videoCanvasExportsRoot)) for (const name of readdirSync(videoCanvasExportsRoot)) if (name.startsWith(`${id}-`) && /^[a-f0-9]{32}-[a-f0-9]{32}(?:\.tmp)?\.mp4$/.test(name)) unlinkSync(join(videoCanvasExportsRoot, name));
        for (const [jobId, job] of videoCanvasExportJobs) if (job.canvasId === id && job.accountId === user.accountId) { canvasExportStore.remove(jobId); videoCanvasExportJobs.delete(jobId); }
        sendJson(res, 200, { ok: true });
      } catch (error) { sendJson(res, 400, { message: error instanceof Error ? error.message : "删除画布失败。" }); }
      return;
    }
    sendJson(res, 405, { message: "不支持的操作。" }); return;
  }

  if (req.url?.match(/^\/workbench\/volcano-video\/templates(?:\/[a-f0-9]{32})?$/)) {
    const user = requireVolcanoVideoUser(req, res);
    if (!user) return;
    if (req.url === "/workbench/volcano-video/templates" && req.method === "GET") { sendJson(res, 200, { templates: videoTemplates.list(user).map((item) => publicVideoTemplate(item, user)) }); return; }
    if (req.url === "/workbench/volcano-video/templates" && req.method === "POST") { void handleVideoTemplateCreate(req, res, user); return; }
    const id = req.url.match(/\/templates\/([a-f0-9]{32})$/)?.[1];
    const item = id && videoTemplates.get(id, user);
    if (!item) { sendJson(res, 404, { message: "样片不存在。" }); return; }
    if (req.method === "PATCH") { void handleVideoTemplateUpdate(req, res, id, user); return; }
    if (req.method === "DELETE") { try { videoTemplates.remove(id, user); sendJson(res, 200, { ok: true }); } catch (error) { sendJson(res, 400, { message: error instanceof Error ? error.message : "删除样片失败。" }); } return; }
    sendJson(res, 405, { message: "不支持的操作。" }); return;
  }

  const reconcile = req.url?.match(/^\/workbench\/volcano-video\/tasks\/([A-Za-z0-9_-]+)\/reconcile$/);
  if (reconcile && req.method === "POST") {
    const owner = requireVolcanoVideoUser(req,res);
    if (owner) void reconcileVideoSubmission(res,owner,reconcile[1]);
    return;
  }

  const lookup = req.url?.match(/^\/workbench\/volcano-video\/submissions\/([A-Za-z0-9_-]{16,80})$/);
  if (lookup && req.method === "GET") {
    const user = requireVolcanoVideoUser(req, res);
    if (!user) return;
    const task = taskStore.list(user.accountId).find(item => isVolcanoVideoTask(item) && item.accountId === user.accountId && item.input.idempotencyKey === lookup[1]);
    res.setHeader("Cache-Control", "no-store");
    if (task?.submissionDigest && req.headers["x-workbench-content"] && req.headers["x-workbench-content"] !== task.submissionDigest) {
      return sendJson(res,409,{message:"该提交编号已用于另一组参数。"});
    }
    return task ? sendJson(res, 200, { task: publicVideoTask(task, user) }) : sendJson(res, 404, { message: "尚未找到这笔提交。" });
  }

  const gallery = req.url?.match(/^\/workbench\/volcano-video\/gallery(?:\/([A-Za-z0-9_-]{1,100})\/(media|poster))?(?:\?[^#]*)?$/);
  if (gallery && (req.method === "GET" || (req.method === "HEAD" && gallery[2] === "media"))) {
    void handleVideoGallery(req, res, gallery[1], gallery[2]);
    return;
  }

  if (req.url === "/workbench/volcano-video/tasks" && req.method === "GET") {
    const user = requireVolcanoVideoUser(req, res);
    if (user) handleVolcanoVideoTaskList(res, user);
    return;
  }

  if (req.url === "/workbench/volcano-video/tasks" && req.method === "POST") {
    void handleVolcanoVideoTaskCreate(req, res);
    return;
  }

  if (req.url?.match(/^\/workbench\/volcano-video\/tasks\/[^/?]+\/cancel$/) && req.method === "POST") {
    const user = requireVolcanoVideoUser(req, res);
    if (user) void handleVolcanoVideoTaskCancel(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/volcano-video\/tasks\/[^/?]+\/retry$/) && req.method === "POST") {
    const user = requireVolcanoVideoUser(req, res);
    if (user) void handleVolcanoVideoTaskRetry(req, res, user);
    return;
  }

  const videoLink = req.url?.match(/^\/workbench\/volcano-video\/tasks\/([A-Za-z0-9_-]{1,100})\/download-link$/);
  if (videoLink && req.method === "POST") {
    void handleVideoLink(req, res, videoLink[1]);
    return;
  }
  const sharedVideo = req.url?.match(/^\/workbench\/volcano-video\/downloads\/([A-Za-z0-9_-]{1,100})(?:\?[^#]*)?$/);
  if (sharedVideo && ["GET","HEAD"].includes(req.method)) {
    handleSharedVideo(req, res, sharedVideo[1]);
    return;
  }

  const videoResult = req.url?.match(/^\/workbench\/volcano-video\/tasks\/([A-Za-z0-9_-]{1,100})\/(media|poster)(?:\?[^#]*)?$/);
  if (videoResult && (req.method === "GET" || (req.method === "HEAD" && videoResult[2] === "media"))) {
    const user = requireVolcanoVideoUser(req, res);
    if (user) void handleVolcanoVideoMedia(req, res, user, videoResult[1], videoResult[2]);
    return;
  }

  if (req.url?.match(/^\/workbench\/volcano-video\/tasks\/[^/?]+$/) && req.method === "GET") {
    const user = requireVolcanoVideoUser(req, res);
    if (user) handleVolcanoVideoTaskGet(req, res, user);
    return;
  }

  const taskDetail = req.url?.match(/^\/workbench\/tasks\/([a-zA-Z0-9_-]+)$/);
  if (req.method === "GET" && taskDetail) {
    const user = requireUser(req,res);
    if (!user) return;
    const task = taskStore.get(taskDetail[1]);
    if (!task || !ownsTask(task,user) || task.suiteId || isVolcanoVideoTask(task) || !canUseModule(user,moduleForTask(task))) {
      return sendJson(res,404,{message:"任务不存在或无权访问。"});
    }
    return sendJson(res,200,{task:publicTask(task)});
  }

  const taskList = req.url?.match(/^\/workbench\/tasks(?:\?module=(video|cutout))?$/);
  if (taskList && req.method === "GET") {
    const user = requireUser(req, res);
    if (user) handleTasksList(res, user, taskList[1]);
    return;
  }

  if (req.url === "/workbench/product-suite-prompt-sets" && req.method === "GET") {
    const user = requireUser(req, res);
    if (user) handleProductSuitePromptSetList(res, user);
    return;
  }

  if (req.url === "/workbench/product-suite-prompt-sets" && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleProductSuitePromptSetCreate(req, res, user);
    return;
  }

  if (req.url === "/workbench/product-suite-prompt-sets/preview" && req.method === "POST") {
    if (!requireUser(req, res)) return;
    void handleProductSuitePromptPreview(req, res);
    return;
  }

  if (req.url?.match(/^\/workbench\/product-suite-prompt-sets\/[^/?]+$/) && req.method === "PATCH") {
    const user = requireUser(req, res);
    if (user) void handleProductSuitePromptSetUpdate(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/product-suite-prompt-sets\/[^/?]+$/) && req.method === "DELETE") {
    const user = requireUser(req, res);
    if (user) handleProductSuitePromptSetDelete(req, res, user);
    return;
  }

  if (req.url === "/workbench/product-suites" && req.method === "GET") {
    const user = requireUser(req, res);
    if (user) handleProductSuiteList(res, user);
    return;
  }

  if (req.url === "/workbench/product-suites" && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleProductSuiteCreate(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/product-suites\/[^/?]+$/) && req.method === "GET") {
    const user = requireUser(req, res);
    if (user) handleProductSuiteGet(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/product-suites\/[^/?]+$/) && req.method === "PATCH") {
    const user = requireUser(req, res);
    if (user) void handleProductSuitePatch(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/product-suites\/[^/]+\/retry\/[^/?]+/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) handleProductSuiteRetry(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/product-suites\/[^/]+\/recover-background$/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleProductSuiteRecoverBackground(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/product-suites\/[^/]+\/download\.zip/) && req.method === "GET") {
    const user = requireUser(req, res);
    if (user) void handleProductSuiteDownload(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/product-suites\/[^/?]+/) && req.method === "DELETE") {
    const user = requireUser(req, res);
    if (user) handleProductSuiteDelete(req, res, user);
    return;
  }

  if (req.url === "/workbench/stage-image" && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleStageImage(req, res, user);
    return;
  }

  if (req.url === "/workbench/video-remixes" && req.method === "GET") {
    const user = requireUser(req, res);
    if (user) handleVideoRemixList(res, user);
    return;
  }

  if (req.url === "/workbench/video-remixes" && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleVideoRemixCreate(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/media\/[^/?]+/) && ["GET", "HEAD"].includes(req.method)) {
    const user = requireUser(req, res);
    if (user) handleVideoRemixMedia(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/source-video/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleVideoRemixSourceUpload(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/product-images/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleVideoRemixProductImage(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/script/) && req.method === "PATCH") {
    const user = requireUser(req, res);
    if (user) void handleVideoRemixScriptPatch(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/analyze/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleVideoRemixAnalyze(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/confirm-script/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleVideoRemixConfirmScript(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/storyboards/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleVideoRemixStoryboardGenerate(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/shots\/[^/]+\/retry-image/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleVideoRemixImageRetry(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/shots\/[^/]+\/approve-image/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) handleVideoRemixImageApprove(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/videos/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleVideoRemixVideoGenerate(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/]+\/shots\/[^/]+\/retry-video/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleVideoRemixVideoRetry(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/?]+$/) && req.method === "GET") {
    const user = requireUser(req, res);
    if (user) handleVideoRemixGet(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/video-remixes\/[^/?]+$/) && req.method === "DELETE") {
    const user = requireUser(req, res);
    if (user) handleVideoRemixDelete(req, res, user);
    return;
  }

  if (req.url === "/workbench/tasks" && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleTasksCreate(req, res, user);
    return;
  }

  if (req.url === "/wavespeed/video/generate" && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) void handleTasksCreate(req, res, user, true);
    return;
  }

  if (req.url?.match(/^\/workbench\/tasks\/[^/]+\/retry/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) handleTaskRetry(req, res, user);
    return;
  }

  if (req.url?.match(/^\/workbench\/tasks\/[^/]+\/cancel/) && req.method === "POST") {
    const user = requireUser(req, res);
    if (user) handleTaskCancel(req, res, user);
    return;
  }

  if (req.url?.startsWith("/wavespeed/predictions/") && req.method === "GET") {
    const user = requireUser(req, res);
    if (!user) return;
    if (!canUseModule(user, "image")) { sendJson(res, 403, { message: "你没有图片创作权限。" }); return; }
    void handlePredictionResult(req, res);
    return;
  }

  serveStatic(req, res);
});

httpServer.on("clientError", (error, socket) => {
  console.warn("Rejected malformed client request", { code: error.code || "unknown", bytesParsed: error.bytesParsed || 0 });
  socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
});

for (const project of videoRemixStore.list()) {
  if (project.status !== "analyzing") continue;
  const error = "视频分析因服务重启中断，请重新分析。";
  videoRemixStore.patch(project.id, { status: "error", error, analysisError: error });
}

httpServer.listen(port, host, () => {
  console.log(`AI image workbench listening on http://${host}:${port}`);
});

for (const task of taskStore.list().filter((item) => !item.suiteId)) {
  const action = recoveryAction(task);
  if (action === "resume-download") {
    try { volcanoKeyForTask(task); } catch { continue; }
    const recovered = patchTaskAndUsage(task.id, {
      status:"queued", error:"", warning:"正在恢复已生成的视频。", downloadRecoveryAttempted:true,
    });
    if (recovered) taskScheduler.enqueue(recovered);
  }
  if (action === "enqueue") {
    recordUsageTask(task);
    taskScheduler.enqueue(task);
  }
  if (action === "requeue") {
    const recovered = patchTaskAndUsage(task.id, { status: "queued", error: "" });
    if (recovered) taskScheduler.enqueue(recovered);
  }
  if (action === "cancel") patchTaskAndUsage(task.id, { status: "cancelled", cancelledAt: new Date().toISOString() }, true);
}

recoverSuites(taskStore, productSuiteStore, task => taskScheduler.enqueue(task), (id, changes) => patchTaskAndUsage(id,changes,true));

async function checkMigratedAccounts() {
  let verified = 0, failed = 0;
  for (const user of usersStore().users.filter(item => item.volcanoAccountKey)) {
    try {
      await volcanoBindings.update(user.username, { verify: true, accountId:user.accountId, expectedBindingId:user.volcanoBindingId });
      verified++;
    } catch { failed++; }
  }
  console.info("[maintenance] account verification", JSON.stringify({ verified, failed }));
}

if (process.env.WORKBENCH_CHECK_MIGRATION === "1") {
  void checkMigratedAccounts().catch(() => console.warn("[maintenance] account verification unavailable"));
  void usageSynchronizer.sync({ force:true })
    .then(result => console.info("[maintenance] outstanding billing", result.pendingSyncCount))
    .catch(() => console.warn("[maintenance] billing verification unavailable"));
} else if (usageLedger.pendingCount() > 0) usageSynchronizer.enqueue();
