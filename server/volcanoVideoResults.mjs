import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import ffmpegPath from "ffmpeg-static";
import ffprobeStatic from "ffprobe-static";

const MAX_REDIRECTS = 3;
export const RESULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const execFileAsync = promisify(execFile);
const ffprobePath = ffprobeStatic?.path;

async function isH264(path) {
  if (!ffprobePath || !ffmpegPath) throw new Error("Video compatibility tools are unavailable on the server.");
  const { stdout } = await execFileAsync(ffprobePath, ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", path], { timeout: 60_000, maxBuffer: 1024 * 1024 });
  const streams = JSON.parse(stdout).streams || [];
  const video = streams.find((stream) => stream.codec_type === "video");
  if (!video) throw new Error("Seedance result contains no video stream.");
  return String(video.codec_name).toLowerCase() === "h264";
}

async function canReuseResult(path, maxBytes) {
  try {
    const file = lstatSync(path);
    if (!file.isFile() || !file.size || file.size > maxBytes || !await isH264(path)) return false;
    await execFileAsync(ffmpegPath, ["-nostdin", "-v", "error", "-xerror", "-i", path, "-map", "0:v:0", "-map", "0:a?", "-f", "null", "-"], {timeout:120_000});
    return true;
  } catch { return false; }
}

async function ensureBrowserCompatibleVideo(path, outputPath, timeoutMs) {
  if (await isH264(path)) return false;
  await execFileAsync(ffmpegPath, ["-y", "-i", path, "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "0", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-tag:v", "avc1", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-f", "mp4", outputPath], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
  return true;
}

function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const octets = address.split(".").map(Number);
    const [a, b, c] = octets;
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 0 || b === 168))
      || (a === 198 && (b === 18 || b === 19 || b === 51))
      || (a === 203 && b === 0 && c === 113));
  }
  if (family === 6) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith("::ffff:")) return isPublicAddress(normalized.slice(7));
    return /^[23][0-9a-f]{0,3}:/i.test(normalized) && !normalized.startsWith("2001:db8:");
  }
  return false;
}

async function safeResultUrl(value, lookupImpl) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Seedance returned an invalid video URL."); }
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Seedance result downloads must use HTTPS without credentials.");
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error("Seedance result URL must use a public host.");
  }
  const addresses = isIP(hostname) ? [{ address: hostname }] : await lookupImpl(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) throw new Error("Seedance result URL must use a public host.");
  return url;
}

const tooLarge = () => new Error("Seedance video exceeds the local storage size limit.");

async function downloadVideo(source, path, { fetchImpl, lookupImpl, maxBytes, timeoutMs, idleTimeoutMs, retryDelayMs }) {
  const deadline = AbortSignal.timeout(timeoutMs);
  const file = await open(path, "wx", 0o600);
  let offset = 0;
  let validator = "";
  let total = null;
  let sourceUrl;
  let failures = 0;
  try {
    // A CDN may satisfy an open-ended Range with several smaller responses.
    // Bound even successful requests against pathological one-byte ranges.
    for (let requests = 0; failures < 5 && requests < 16_384; requests++) {
      if (deadline.aborted) break;
      if (failures) await delay(retryDelayMs * 2 ** (failures-1), undefined, {signal:deadline}).catch(()=>{});
      if (deadline.aborted) break;
      failures++;
      // Append only when the server can verify that the object has not changed.
      const resume = offset > 0 && validator && (total === null || offset < total);
      const previousOffset = offset;
      const headers = { "Accept-Encoding":"identity" };
      if (resume) {
        headers.Range = "bytes=" + offset + "-";
        headers["If-Range"] = validator;
      }
      const idle = new AbortController();
      const signal = AbortSignal.any([idle.signal,deadline]);
      const timer = setTimeout(()=>idle.abort(),idleTimeoutMs);
      let response;
      try {
        sourceUrl ||= await safeResultUrl(source, lookupImpl);
        let url = sourceUrl;
        for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect++) {
          response = await fetchImpl(url, { headers, redirect:"manual", signal });
          if (![301,302,303,307,308].includes(response.status)) break;
          const location = response.headers.get("location");
          await response.body?.cancel();
          if (!location || redirect === MAX_REDIRECTS) throw new Error("Seedance video download redirected too many times.");
          url = await safeResultUrl(new URL(location,url).href,lookupImpl);
        }
        if ([408,429,500,502,503,504].includes(response.status)) continue;
        if (response.status !== 200 && response.status !== 206) throw new Error(`Seedance video download failed (HTTP ${response.status}).`);
        const type = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (!type.startsWith("video/") && type !== "application/octet-stream") throw new Error("Seedance result is not a video file.");
        if (!response.body) throw new Error("Seedance returned an empty video file.");
        if (!/^(identity)?$/i.test(response.headers.get("content-encoding") || "")) throw new Error("视频下载编码不支持断点校验。");
        const length = response.headers.has("content-length") ? Number(response.headers.get("content-length")) : null;
        if (length !== null && (!Number.isSafeInteger(length) || length < 0 || length > maxBytes)) throw tooLarge();
        const etag = response.headers.get("etag");
        const identity = etag?.startsWith('"') ? etag : response.headers.get("last-modified");
        let end = length;
        if (response.status === 206) {
          const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get("content-range") || "");
          const size = Number(range?.[3]);
          end = Number(range?.[2]) + 1;
          if (!resume || !range || !Number.isSafeInteger(size) || !Number.isSafeInteger(end) ||
              Number(range[1]) !== offset || end <= offset || end > size ||
              (total !== null && size !== total) || (length !== null && offset + length !== end) ||
              (identity && identity !== validator)) throw new Error("视频续传数据不一致，请恢复结果。");
          total = size;
        } else {
          if (offset) await file.truncate(0);
          offset = 0;
          validator = identity;
          total = length;
        }
        if (total > maxBytes) throw tooLarge();
        for await (const chunk of Readable.fromWeb(response.body, {signal})) {
          timer.refresh();
          if (offset + chunk.length > maxBytes) throw tooLarge();
          if (end !== null && offset + chunk.length > end) throw new Error("视频下载长度校验失败。");
          let pos = 0;
          while (pos < chunk.length) {
            const {bytesWritten} = await file.write(chunk,pos,chunk.length-pos,offset);
            if (!bytesWritten) throw new Error("视频写入失败。");
            offset += bytesWritten;
            pos += bytesWritten;
          }
        }
        if (offset && (total === null || offset === total)) return;
        if (response.status === 206 && offset === end) failures = 0;
      } catch (err) {
        const code = err.cause?.code || err.code || "";
        if (!signal.aborted && !/^(terminated|fetch failed|socket hang up)$/i.test(err.message) &&
            !/^(UND_ERR_|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ETIMEDOUT|EPIPE|ERR_STREAM_PREMATURE_CLOSE)/.test(code)) throw err;
      } finally {
        // Count stalled attempts only. A validated range can advance even if its stream breaks.
        if (response?.status === 206 && offset > previousOffset) failures = 0;
        clearTimeout(timer);
        if (response?.body && !response.body.locked) await response.body.cancel().catch(()=>{});
      }
    }
    throw new Error("视频下载中断，自动续传未完成。请点击「恢复结果」继续保存。");
  } finally {
    await file.close();
  }
}

export function createVolcanoVideoResultStore({
  root,
  fetchImpl = globalThis.fetch,
  lookupImpl = lookup,
  maxBytes = 750 * 1024 * 1024,
  maxStorageBytes = 15 * 1024 * 1024 * 1024,
  timeoutMs = 45 * 60 * 1000,
  idleTimeoutMs = 30_000,
  retryDelayMs = 1000,
  prepareVideo = ensureBrowserCompatibleVideo,
} = {}) {
  if (!root) throw new Error("A result storage directory is required.");
  if (typeof fetchImpl !== "function") throw new Error("A Fetch implementation is required.");
  let reservedBytes = 0;

  return async function storeResult(taskId, sourceUrl) {
    const id = String(taskId || "");
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error("Invalid video task ID.");
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const destination = join(root, `${id}.mp4`);
    const mediaUrl = `/workbench/volcano-video/tasks/${encodeURIComponent(id)}/media`;
    // The process can exit after the atomic rename but before the ledger update.
    if (existsSync(destination) && await canReuseResult(destination, maxBytes)) return mediaUrl;
    const storedBytes = readdirSync(root).reduce((total, name) => {
      if (!/^[A-Za-z0-9_-]{1,100}\.mp4$/.test(name)) return total;
      try { return total + statSync(join(root, name)).size; } catch { return total; }
    }, 0);
    if (storedBytes + reservedBytes + maxBytes > maxStorageBytes) throw new Error("Seedance result storage is full; remove older videos before generating more.");
    reservedBytes += maxBytes;
    try {
      const temporary = join(root, `${id}.${process.pid}.${Date.now()}.download.tmp`);
      const compatible = join(root, `${id}.${process.pid}.${Date.now()}.compatible.tmp`);
      try {
        await downloadVideo(sourceUrl, temporary, {fetchImpl,lookupImpl,maxBytes,timeoutMs,idleTimeoutMs,retryDelayMs});
        const transcoded = await prepareVideo(temporary, compatible, timeoutMs);
        const source = transcoded ? compatible : temporary;
        if (statSync(source).size > maxBytes) throw new Error("Browser-compatible Seedance video exceeds the local storage size limit.");
        renameSync(source, destination);
        if (existsSync(temporary)) unlinkSync(temporary);
      } catch (error) {
        try { if (existsSync(temporary)) unlinkSync(temporary); } catch { /* Keep the original storage error. */ }
        try { if (existsSync(compatible)) unlinkSync(compatible); } catch { /* Keep the original storage error. */ }
        throw error;
      }
      return mediaUrl;
    } finally {
      reservedBytes -= maxBytes;
    }
  };
}

export function pruneVolcanoVideoResults({ root, maxAgeMs = RESULT_RETENTION_MS, now = Date.now() } = {}) {
  if (!root || !existsSync(root)) return 0;
  let removed = 0;
  for (const name of readdirSync(root)) {
    if (!/^(?:[A-Za-z0-9_-]{1,100}\.mp4|[A-Za-z0-9_-]{1,100}\.\d+\.\d+(?:\.(?:download|compatible))?\.tmp)$/.test(name)) continue;
    const path = join(root, name);
    try {
      const retention = name.endsWith(".tmp") ? 24 * 60 * 60 * 1000 : maxAgeMs;
      if (now - statSync(path).mtimeMs > retention) {
        unlinkSync(path);
        removed += 1;
      }
    } catch { /* A concurrently removed result needs no cleanup. */ }
  }
  return removed;
}
