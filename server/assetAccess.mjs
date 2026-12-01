import { createHmac, timingSafeEqual } from "node:crypto";

const ASSET_ID = /^[a-f0-9]{32}$/;

function signature(payload, secret) {
  return createHmac("sha256", String(secret || "")).update(payload).digest("base64url");
}

export function createSignedAssetUrl(assetId, { baseUrl, secret, ttlMs = 2 * 60 * 60 * 1000, now = Date.now() } = {}) {
  if (!ASSET_ID.test(String(assetId || ""))) throw new Error("素材 ID 无效。");
  if (!secret) throw new Error("未配置素材签名密钥。");
  let base;
  try { base = new URL(String(baseUrl || "")); } catch { throw new Error("未配置服务公网地址，暂时不能使用上传的视频参考素材。"); }
  if (base.protocol !== "https:" || base.username || base.password || base.pathname !== "/" || base.search || base.hash) throw new Error("服务公网地址必须是有效的 HTTPS 地址。");
  const payload = Buffer.from(JSON.stringify({ id: assetId, exp: Math.floor((now + ttlMs) / 1000) })).toString("base64url");
  const token = `${payload}.${signature(payload, secret)}`;
  return new URL(`/workbench/_provider/assets/${assetId}?token=${encodeURIComponent(token)}`, base).toString();
}

export function verifySignedAssetToken(assetId, token, { secret, now = Date.now() } = {}) {
  if (!ASSET_ID.test(String(assetId || "")) || !secret || typeof token !== "string") return false;
  const [payload, supplied, extra] = token.split(".");
  if (!payload || !supplied || extra) return false;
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
