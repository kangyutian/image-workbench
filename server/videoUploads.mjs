import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateAssetMetadata } from "./assetLibrary.mjs";

const MiB = 1024 * 1024;
const TTL = 60 * 60 * 1000;
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const conflict = () => fail(409, "上传位置已失效，请重新选择文件。");

function metadata(req, mimeType, size) {
  const name = new URL(req.url, "http://localhost").searchParams.get("name");
  const meta = validateAssetMetadata({ name, mimeType, size });
  if (meta.mimeType === "video/webm") throw fail(400, "参考视频仅支持 MP4 或 MOV。");
  if (meta.kind === "image" && meta.size >= 30 * MiB) throw fail(413, "单张参考图片须小于 30 MB。");
  return meta;
}

function readHeaders(req) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(req.headers["content-range"] || "");
  const start = Number(match?.[1]), end = Number(match?.[2]), size = Number(match?.[3]);
  const length = end - start + 1;
  if (!match || ![start, end, size].every(Number.isSafeInteger) || end >= size || length < 1 ||
      length > MiB || length !== Number(req.headers["content-length"])) throw fail(400, "上传分段范围或长度无效。");
  return { start, length, meta:metadata(req, req.headers["content-type"], size) };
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
  const path = (id, extension) => join(root, id + extension);

  // Restore reservations as well as receipts. Never take a filesystem path or
  // a busy flag from disk. A damaged checkpoint must not free its ID for reuse.
  for (const name of existsSync(root) ? readdirSync(root) : []) {
    const id = /^([a-f0-9-]{36})\.json$/.exec(name)?.[1];
    if (!id) continue;
    const file = join(root, name);
    try {
      const { accountId, meta, next, previous, hash, checksum, last, receipt } = JSON.parse(readFileSync(file, "utf8"));
      if (!accountId || !Number.isFinite(last) || !Number.isSafeInteger(next) || !Number.isSafeInteger(previous) ||
          previous < 0 || previous >= next || next > validateAssetMetadata(meta).size || !/^[a-f0-9]{64}$/.test(hash) ||
          (receipt && (receipt.next !== next || next !== meta.size))) throw conflict();
      sessions.set(id, { id, accountId, meta, next, previous, hash, checksum, last, receipt });
    } catch (error) {
      if (error.code) throw error;
      sessions.set(id, { id, last:statSync(file).mtimeMs });
    }
  }

  async function checkpoint({id, accountId, meta, next, previous, hash, prefix, last, receipt}) {
    const checksum = prefix?.copy().digest("hex");
    const data = JSON.stringify({accountId, meta, next, previous, hash, checksum, last, receipt});
    await writeFile(path(id,".tmp"), data, {mode:0o600});
    await rename(path(id,".tmp"), path(id,".json"));
  }

  // Rebuild the running checksum once on first use after restart. No file
  // rereads on a healthy transfer and no bulk data scan at server startup.
  async function restorePrefix(session) {
    const prefix = createHash("sha256");
    for await (const chunk of createReadStream(path(session.id,".part"), {highWaterMark:MiB})) prefix.update(chunk);
    if (prefix.copy().digest("hex") !== session.checksum) throw conflict();
    session.prefix = prefix;
  }

  function discard({id}) {
    for (const ext of [".part", ".json", ".tmp"]) {
      try { unlinkSync(path(id,ext)); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    sessions.delete(id);
  }

  function cleanup() {
    const cutoff = now() - TTL;
    for (const session of sessions.values()) {
      if (!session.busy && session.last <= cutoff) discard(session);
    }
    // Includes legacy parts and crashes before the first checkpoint.
    mkdirSync(root, {recursive:true, mode:0o700});
    for (const name of readdirSync(root)) {
      const id = /^([a-f0-9-]{36})\.(?:part|tmp)$/.exec(name)?.[1];
      if (id && !sessions.has(id) && statSync(join(root,name)).mtimeMs <= cutoff) unlinkSync(join(root,name));
    }
  }

  function lookup(actor, id, meta) {
    if (!actor.accountId || !/^[a-f0-9-]{36}$/.test(id)) throw fail(400, "上传编号无效。");
    const session = sessions.get(id);
    if (!session) {
      if (existsSync(path(id,".part"))) throw conflict();
      return;
    }
    if (session.accountId !== actor.accountId || session.meta.size !== meta.size ||
        session.meta.name !== meta.name || session.meta.mimeType !== meta.mimeType) throw conflict();
    if (session.busy) throw fail(503, "上一分段正在保存。");
    if (session.last <= now() - TTL) {
      discard(session);
      return;
    }
    // A crash during publication is ambiguous. Never republish or report
    // completion without a saved receipt, or append to a mismatched prefix.
    if (!session.receipt && (session.next === meta.size ||
        statSync(path(id,".part"), {throwIfNoEntry:false})?.size !== session.next)) throw conflict();
    return session;
  }

  async function status(req, actor, id) {
    const meta = metadata(req, req.headers["x-upload-type"], req.headers["x-upload-size"]);
    const session = lookup(actor, id, meta);
    if (session && !session.receipt && !session.prefix) {
      session.busy = true;
      try { await restorePrefix(session); }
      finally { session.busy = false; }
    }
    return session?.receipt || {next:session?.next ?? 0};
  }

  async function receive(req, actor, id) {
    const {start, length, meta} = readHeaders(req);
    let session = lookup(actor, id, meta);
    if (!session) {
      if (start !== 0) throw conflict();
      let reserved = 0, personal = 0;
      for (const item of sessions.values()) {
        if (item.receipt || !item.meta) continue;
        reserved += item.meta.size;
        if (item.accountId === actor.accountId) personal += item.meta.size;
      }
      if (reserved + meta.size > 2048 * MiB || personal + meta.size > 600 * MiB || sessions.size >= 4096)
        throw fail(429, "暂存中的上传过多，请稍后重试。");
      mkdirSync(root, {recursive:true, mode:0o700});
      session = {id, accountId:actor.accountId, meta, next:0, prefix:createHash("sha256")};
      sessions.set(id,session);
    }
    // Reserve before the first await, including the time spent reading the body.
    session.busy = true;
    try {
      const {data, hash} = await readPart(req, length);
      if (!session.receipt && !session.prefix) await restorePrefix(session);
      if (start === session.previous && hash === session.hash) return session.receipt || { next:session.next };
      if (session.receipt || start !== session.next) throw conflict();
      const part = path(id,".part");
      await writeFile(part, data, { flag:start ? "a" : "wx", mode:0o600 });
      session.previous = start;
      session.hash = hash;
      session.next = start + length;
      if (session.next < meta.size) session.prefix.update(data);
      else session.prefix = undefined;
      session.last = now();
      await checkpoint(session);
      if (session.next < meta.size) return { next:session.next };
      if (statSync(part).size !== meta.size) throw conflict();
      try {
        const result = await publish(part, meta, actor);
        session.receipt = { next:session.next, ...result };
      } catch (error) {
        discard(session);
        throw error;
      }
      session.last = now();
      await checkpoint(session);
      return session.receipt;
    } finally {
      session.busy = false;
      if (!session.next) sessions.delete(id);
    }
  }
  return { receive, status, cleanup };
}
