import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { execFile } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import ffmpegPath from "ffmpeg-static";
import ffprobeStatic from "ffprobe-static";

const MAX_REDIRECTS = 3;
const RESULT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const execFileAsync = promisify(execFile);
const ffprobePath = ffprobeStatic?.path;

async function ensureBrowserCompatibleVideo(path, outputPath, timeoutMs) {
  if (!ffprobePath || !ffmpegPath) throw new Error("Video compatibility tools are unavailable on the server.");
  const { stdout } = await execFileAsync(ffprobePath, ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", path], { timeout: 60_000, maxBuffer: 1024 * 1024 });
  const streams = JSON.parse(stdout).streams || [];
  const video = streams.find((stream) => stream.codec_type === "video");
  if (!video) throw new Error("Seedance result contains no video stream.");
  if (String(video.codec_name).toLowerCase() === "h264") return false;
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

export function createVolcanoVideoResultStore({
  root,
  fetchImpl = globalThis.fetch,
  lookupImpl = lookup,
  maxBytes = 750 * 1024 * 1024,
  maxStorageBytes = 15 * 1024 * 1024 * 1024,
  timeoutMs = 45 * 60 * 1000,
} = {}) {
  if (!root) throw new Error("A result storage directory is required.");
  if (typeof fetchImpl !== "function") throw new Error("A Fetch implementation is required.");
  let reservedBytes = 0;

  return async function storeResult(taskId, sourceUrl) {
    const id = String(taskId || "");
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error("Invalid video task ID.");
    let url = await safeResultUrl(sourceUrl, lookupImpl);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const storedBytes = readdirSync(root).reduce((total, name) => {
      if (!/^[A-Za-z0-9_-]{1,100}\.mp4$/.test(name)) return total;
      try { return total + statSync(join(root, name)).size; } catch { return total; }
    }, 0);
    if (storedBytes + reservedBytes + maxBytes > maxStorageBytes) throw new Error("Seedance result storage is full; remove older videos before generating more.");
    reservedBytes += maxBytes;
    try {
      let response;
      for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
        response = await fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location || redirect === MAX_REDIRECTS) throw new Error("Seedance video download redirected too many times.");
        url = await safeResultUrl(new URL(location, url).toString(), lookupImpl);
      }
      if (!response?.ok) throw new Error(`Seedance video download failed (HTTP ${response?.status || 0}).`);
      const contentType = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!(contentType.startsWith("video/") || contentType === "application/octet-stream")) throw new Error("Seedance result is not a video file.");
      const advertisedSize = Number(response.headers.get("content-length") || 0);
      if (advertisedSize > maxBytes) throw new Error("Seedance video exceeds the local storage size limit.");
      if (!response.body) throw new Error("Seedance returned an empty video file.");

      const destination = join(root, `${id}.mp4`);
      const temporary = join(root, `${id}.${process.pid}.${Date.now()}.download.tmp`);
      const compatible = join(root, `${id}.${process.pid}.${Date.now()}.compatible.tmp`);
      let bytes = 0;
      const limiter = new Transform({
        transform(chunk, _encoding, callback) {
          bytes += chunk.length;
          callback(bytes > maxBytes ? new Error("Seedance video exceeds the local storage size limit.") : null, chunk);
        },
      });
      try {
        await pipeline(Readable.fromWeb(response.body), limiter, createWriteStream(temporary, { flags: "wx", mode: 0o600 }));
        if (bytes === 0) throw new Error("Seedance returned an empty video file.");
        const transcoded = await ensureBrowserCompatibleVideo(temporary, compatible, timeoutMs);
        const source = transcoded ? compatible : temporary;
        if (statSync(source).size > maxBytes) throw new Error("Browser-compatible Seedance video exceeds the local storage size limit.");
        renameSync(source, destination);
        if (existsSync(temporary)) unlinkSync(temporary);
      } catch (error) {
        try { if (existsSync(temporary)) unlinkSync(temporary); } catch { /* Keep the original storage error. */ }
        try { if (existsSync(compatible)) unlinkSync(compatible); } catch { /* Keep the original storage error. */ }
        throw error;
      }
      return `/workbench/volcano-video/tasks/${encodeURIComponent(id)}/media`;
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
