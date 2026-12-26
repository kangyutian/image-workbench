import { createHash, createHmac } from "node:crypto";
import { lstatSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { issueDownloadToken, verifyDownloadToken } from "./mcpDownloads.mjs";
import { isVolcanoVideoTask } from "./volcanoVideoAccess.mjs";
import { volcanoVideoStatus, volcanoVideoUrlFrom } from "./volcanoVideo.mjs";
import { RESULT_RETENTION_MS } from "./volcanoVideoResults.mjs";

const TOS_ORIGIN = "https://ark-acg-cn-beijing.tos-cn-beijing.volces.com";
const MIN_REMAINING = 2 * 60_000;
const LOCAL_TTL = 30 * 60_000;
const KIND = "volcano-video-mp4";
const PROBE_BYTES = 32;

function signedOriginal(data, id, now) {
  if (String(data?.id ?? data?.task_id) !== String(id) ||
      volcanoVideoStatus(String(data.status).toLowerCase()) !== "done") return null;
  const url = new URL(volcanoVideoUrlFrom(data));
  if (url.origin !== TOS_ORIGIN || url.username || url.password || url.hash) return null;
  const params = url.searchParams;
  const date = params.get("X-Tos-Date");
  const ttl = params.get("X-Tos-Expires");
  if (!params.get("X-Tos-Signature") || !/^\d{8}T\d{6}Z$/.test(date) ||
      !/^\d{1,5}$/.test(ttl) || Number(ttl) > 86400) return null;
  const start = Date.parse(date.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, "$1-$2-$3T$4:$5:$6Z"));
  const expiresAt = start + Number(ttl) * 1000;
  if (!Number.isFinite(start) || start > now + 60_000 || expiresAt <= now + MIN_REMAINING) return null;
  return { source: "provider", url: url.href, expiresAt };
}

// A successful task lookup can still give an expired URL. Probe just the MP4 header,
// without any workbench cookies or provider API key. Prefer our copy after transcoding.
async function matchesStoredFile(url, path, size, fetchImpl) {
  if (size < PROBE_BYTES) return false;
  const response = await fetchImpl(url, {
    headers: { Range: "bytes=0-" + (PROBE_BYTES - 1) },
    redirect: "error", credentials: "omit", signal: AbortSignal.timeout(3000),
  });
  try {
    if (response.status !== 206 ||
        response.headers.get("content-range") !== "bytes 0-" + (PROBE_BYTES - 1) + "/" + size ||
        !/^video\/mp4\b/i.test(response.headers.get("content-type") || "") ||
        !/^attachment\b/i.test(response.headers.get("content-disposition") || "")) return false;
    const header = Buffer.alloc(PROBE_BYTES);
    const file = await open(path,"r");
    try {
      if ((await file.read(header, 0, PROBE_BYTES, 0)).bytesRead !== PROBE_BYTES) return false;
    } finally {
      await file.close();
    }
    let offset = 0;
    for await (const chunk of response.body) {
      if (!header.subarray(offset, offset + chunk.length).equals(chunk)) return false;
      offset += chunk.length;
    }
    return offset === PROBE_BYTES;
  } finally {
    if (!response.bodyUsed) await response.body?.cancel();
  }
}

export function videoFileVersion(stats) {
  return createHash("sha256").update([stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs].join(":")).digest("hex");
}

export function createVideoLinks({ root, secret, readTask, canDownload, query, fetchImpl = fetch, now = Date.now }) {
  const signingKey = secret && createHmac("sha256",secret).update(KIND).digest("hex");
  const pending = new Map();

  function snapshot(id) {
    if (!signingKey || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) return null;
    const task = readTask(id);
    if (!isVolcanoVideoTask(task) || task.status !== "done" || !task.accountId ||
        !canDownload(task.accountId)) return null;
    const path = join(root, id + ".mp4");
    const file = lstatSync(path, {throwIfNoEntry:false});
    if (!file?.isFile() || !file.size || file.mtimeMs + RESULT_RETENTION_MS <= now()) return null;
    const version = videoFileVersion(file);
    // Bind tickets to this owner and file without putting user identifiers in the URL.
    const binding = createHash("sha256").update(JSON.stringify([task.accountId,version])).digest("base64url");
    return {task,path,file,version,binding};
  }

  async function original({ task, path, file }) {
    if (task.volcanoCredential?.provider !== "cme" || !task.providerTaskId ||
        now() - file.mtimeMs >= 86400_000) return null;
    try {
      const link = signedOriginal(await query(task), task.providerTaskId, now());
      if (link && await matchesStoredFile(link.url,path,file.size,fetchImpl)) return link;
    } catch {
      // A missing original key or a transient error must not block a local download.
    }
    return null;
  }

  async function issue(id, accountId) {
    const entry = snapshot(id);
    if (!entry || entry.task.accountId !== accountId) return null;
    const key = id + ":" + entry.binding;
    if (!pending.has(key)) pending.set(key, original(entry).finally(() => pending.delete(key)));
    const link = await pending.get(key);
    const current = snapshot(id);
    if (current?.binding !== entry.binding || current.task.providerTaskId !== entry.task.providerTaskId) return null;
    const issuedAt = now();
    if (link && link.expiresAt > issuedAt + MIN_REMAINING) return link;
    const expiresAt = Math.min(issuedAt + LOCAL_TTL, entry.file.mtimeMs + RESULT_RETENTION_MS);
    const ticket = issueDownloadToken(signingKey, {kind:KIND, id, accountId:entry.binding}, expiresAt-issuedAt, issuedAt);
    return {source:"workbench", url:"/workbench/volcano-video/downloads/" + id + "?ticket=" + ticket, expiresAt};
  }

  function verify(id, ticket) {
    if (!signingKey || !/^[\w-]+\.[\w-]+$/.test(ticket || "")) return null;
    const claims = verifyDownloadToken(signingKey,ticket,now());
    if (claims?.kind !== KIND || claims.id !== id) return null;
    const entry = snapshot(id);
    if (entry?.binding !== claims.accountId) return null;
    return {path:entry.path,version:entry.version};
  }

  return {issue,verify};
}
