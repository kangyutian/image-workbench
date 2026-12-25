import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateAssetMetadata } from "./assetLibrary.mjs";

const MiB = 1024 * 1024;
const TTL = 60 * 60 * 1000;
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

function readHeaders(req) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(req.headers["content-range"] || "");
  const start = Number(match?.[1]), end = Number(match?.[2]), size = Number(match?.[3]);
  const length = end - start + 1;
  if (!match || ![start, end, size].every(Number.isSafeInteger) || end >= size || length < 1 ||
      length > MiB || length !== Number(req.headers["content-length"])) throw fail(400, "上传分段范围或长度无效。");
  const meta = validateAssetMetadata({
    name: new URL(req.url, "http://localhost").searchParams.get("name"),
    mimeType: req.headers["content-type"], size,
  });
  if (meta.mimeType === "video/webm") throw fail(400, "参考视频仅支持 MP4 或 MOV。");
  if (meta.kind === "image" && size >= 30 * MiB) throw fail(413, "单张参考图片须小于 30 MB。");
  return { start, length, meta };
}

// Buffer only one bounded part per request. Never append an interrupted request to the temp file.
async function readPart(req, length) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > length) throw fail(400, "分段超过声明长度。");
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  const hash = createHash("sha256").update(data).digest("hex");
  if (bytes !== length || hash !== req.headers["x-upload-sha256"]) throw fail(422, "上传分段校验失败。");
  return { data, hash };
}

export function createVideoUploads({ root, publish, now = Date.now }) {
  const sessions = new Map();
  function discard(session) {
    if (!session.receipt) {
      try { unlinkSync(session.path); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    sessions.delete(session.id);
  }

  function cleanup() {
    const cutoff = now() - TTL;
    const active = new Set();
    for (const session of sessions.values()) {
      if (!session.busy && session.last <= cutoff) discard(session);
      else if (!session.receipt) active.add(session.path);
    }
    // Also collect abandoned parts left by a process restart.
    mkdirSync(root, {recursive:true, mode:0o700});
    for (const name of readdirSync(root)) {
      const path = join(root, name);
      if (/^[a-f0-9-]{36}\.part$/.test(name) && !active.has(path) && statSync(path).mtimeMs <= cutoff) unlinkSync(path);
    }
  }

  async function receive(req, actor, id) {
    if (!actor.accountId || !/^[a-f0-9-]{36}$/.test(id)) throw fail(400, "上传编号无效。");
    const {start, length, meta} = readHeaders(req);
    const {data, hash} = await readPart(req, length);
    const conflict = () => fail(409, "上传位置已失效，请重新选择文件。");
    let session = sessions.get(id);
    if (!session) {
      if (start !== 0) throw conflict();
      let reserved = 0, personal = 0;
      for (const item of sessions.values()) {
        if (item.receipt) continue;
        reserved += item.meta.size;
        if (item.accountId === actor.accountId) personal += item.meta.size;
      }
      if (reserved + meta.size > 2048 * MiB || personal + meta.size > 600 * MiB || sessions.size >= 4096)
        throw fail(429, "暂存中的上传过多，请稍后重试。");
      mkdirSync(root, {recursive:true, mode:0o700});
      session = {id, accountId:actor.accountId, meta, next:0, path:join(root, randomUUID()+".part")};
      sessions.set(id,session);
    }
    if (session.accountId !== actor.accountId || session.meta.size !== meta.size ||
        session.meta.name !== meta.name || session.meta.mimeType !== meta.mimeType) throw conflict();
    if (session.busy) throw fail(503, "上一分段正在保存。");
    // A response can be lost after either a write or the final publish.
    if (start === session.previous && hash === session.hash) return session.receipt || { next:session.next };
    if (session.receipt || start !== session.next) throw conflict();
    session.busy = true;
    try {
      await writeFile(session.path, data, { flag:start ? "a" : "wx", mode:0o600 });
      session.previous = start;
      session.hash = hash;
      session.next = start + length;
      if (session.next < meta.size) return { next:session.next };
      if (statSync(session.path).size !== meta.size) throw conflict();
      const result = await publish(session.path, meta, actor);
      session.receipt = { next:session.next, ...result };
      return session.receipt;
    } catch (error) {
      discard(session);
      throw error;
    } finally {
      session.busy = false;
      session.last = now();
    }
  }
  return { receive, cleanup };
}
