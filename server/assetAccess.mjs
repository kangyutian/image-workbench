import { createHmac, timingSafeEqual } from "node:crypto";

const ASSET_ID = /^[a-f0-9]{32}$/;

function signature(payload, secret) {
  return createHmac("sha256", String(secret || "")).update(payload).digest("base64url");
}

function signedMediaUrl(path, assetId, { baseUrl, secret, ttlMs = 2 * 60 * 60 * 1000, now = Date.now() } = {}) {
  if (!secret) throw new Error("未配置素材签名密钥。");
  let base;
  try { base = new URL(String(baseUrl || "")); } catch { throw new Error("未配置服务公网地址，暂时不能使用上传的视频参考素材。"); }
  if (base.protocol !== "https:" || base.username || base.password || base.pathname !== "/" || base.search || base.hash) throw new Error("服务公网地址必须是有效的 HTTPS 地址。");
  const payload = Buffer.from(JSON.stringify({ id: assetId, exp: Math.floor((now + ttlMs) / 1000) })).toString("base64url");
  const token = `${payload}.${signature(payload, secret)}`;
  return new URL(`/workbench/_provider/${path}?token=${encodeURIComponent(token)}`, base).toString();
}

function verifyMediaToken(assetId, token, { secret, now = Date.now() } = {}) {
  if (!secret || typeof token !== "string" || token.length > 512) return false;
  const [payload, supplied, ...extra] = token.split(".");
  if (!payload || !supplied || extra.length) return false;
  let expected;
  try { expected = signature(payload, secret); } catch { return false; }
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(supplied);
  if (expectedBuffer.length !== suppliedBuffer.length || !timingSafeEqual(expectedBuffer, suppliedBuffer)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const expiresAt = Number(data.exp) * 1000;
    return data.id === assetId && Number.isFinite(expiresAt) && expiresAt > now && expiresAt <= now + 2 * 60 * 60 * 1000 + 60_000;
  } catch { return false; }
}

export function createSignedAssetUrl(assetId, options) {
  if (!ASSET_ID.test(String(assetId || ""))) throw new Error("素材 ID 无效。");
  return signedMediaUrl(`assets/${assetId}`, assetId, options);
}

export function verifySignedAssetToken(assetId, token, options) {
  return ASSET_ID.test(String(assetId || "")) && verifyMediaToken(assetId, token, options);
}

// Slot zero is the first frame. Reference images use their one-based prompt order.
// The path and submission tag stay on the server, even when the token is decoded.
function videoImageScope(task, slot, secret) {
  if (task?.input?.provider !== "volcano-official" || task.volcanoCredential?.provider !== "cme"
    || !task.accountId || !task.submissionTag || !/^[A-Za-z0-9_-]+$/.test(task.id || "")
    || !Number.isInteger(slot) || slot < 0 || slot > 30 || !secret) return null;
  const image = slot === 0 ? task.input.firstFrameImage : task.input.referenceImages?.[slot - 1];
  if (!image?.stagedPath || !/^image\/(png|jpeg|webp|gif)$/.test(image.mimeType)) return null;
  const scope = JSON.stringify(["video-image", task.id, task.accountId, task.submissionTag, slot, image.stagedPath, image.mimeType]);
  return { image, id: "video-image." + signature(scope, secret) };
}

export function createSignedVideoImageUrl(task, slot, options) {
  const scope = videoImageScope(task, slot, options?.secret);
  if (!scope) throw new Error("参考图片不可用，请重新上传。");
  return signedMediaUrl(`video-images/${task.id}/${slot}`, scope.id, options);
}

export function verifySignedVideoImage(task, slot, token, options) {
  const scope = videoImageScope(task, slot, options?.secret);
  return scope && verifyMediaToken(scope.id, token, options) ? scope.image : null;
}
