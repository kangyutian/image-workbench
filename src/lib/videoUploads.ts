import { accountFetch } from "./accountFetch";
import type { LibraryAsset } from "./assetApi";
import type { VolcanoVideoStagedImage } from "./volcanoVideoApi";

export type UploadProgress = { percent: number; retrying: boolean };
type Receipt = { next: number; media?: VolcanoVideoStagedImage; asset?: LibraryAsset };
type Cursor = {
  id: string; account: string; offset: number; partBytes: number; limit: number;
  unconfirmedEnd?: number;
};
const pending = new WeakMap<File, Cursor>();
const KiB = 1024;
class RejectedPart extends Error {}
export class InterruptedUpload extends Error {}

// A missing response leaves the outcome unknown, including a truncated 2xx.
async function request(url: string, init: RequestInit): Promise<Receipt | null> {
  const response = await accountFetch(url, {
    ...init, signal: AbortSignal.timeout(init.method === "GET" ? 15_000 : 120_000),
    redirect: "error", mode: "same-origin",
  }).catch(() => null);
  if (!response) return null;
  const ack = await response.json().catch(() => null);
  if (!response.ok) {
    if ([408, 422, 429].includes(response.status) || response.status >= 500 || (response.status === 400 && !ack))
      return null;
    throw new RejectedPart(ack?.message || (response.status === 413 ? "上传文件过大。" : "上传失败（HTTP " + response.status + "）。"));
  }
  return Number.isSafeInteger(ack?.next) ? ack : null;
}

function confirms(ack: Receipt, file: File, end: number) {
  if (ack.next !== end) return false;
  if (end < file.size) return !ack.asset && !ack.media;
  return file.type.startsWith("video/")
    ? !!ack.asset?.id && ack.asset.size === file.size && !ack.media
    : !!ack.media?.stagedUploadId && ack.media.size === file.size && !ack.asset;
}

// Retain the exact outstanding range across manual retries of the same File.
export async function uploadVideoFile(file: File, account: string, report?: (p: UploadProgress) => void,
  active: () => boolean = () => true): Promise<Receipt> {
  if (!account || !file.size) throw new Error("请确认登录账号并选择非空文件。");
  const prior = pending.get(file);
  const cursor: Cursor = prior?.account === account ? prior :
    { id: crypto.randomUUID(), account, offset: 0, partBytes: 256 * KiB, limit: 1024 * KiB };
  pending.set(file, cursor);
  const url = "/workbench/volcano-video/uploads/" + cursor.id + "?name=" + encodeURIComponent(file.name);
  const progress = (retrying: boolean) => report?.({percent: Math.floor(cursor.offset * 100 / file.size), retrying});
  let checks = 0;
  try {
    while (cursor.offset < file.size) {
      if (!active()) throw new Error("已停止上传。");
      const start = cursor.offset;
      const end = cursor.unconfirmedEnd ?? Math.min(file.size, start + cursor.partBytes);
      const started = Date.now();
      let ack: Receipt | null;
      if (cursor.unconfirmedEnd !== undefined) {
        // Poll only the status while the PUT may still be reading, writing or publishing.
        progress(true);
        await new Promise(resolve => setTimeout(resolve, 400 * 2 ** Math.min(checks, 2)));
        if (!active()) throw new Error("已停止上传。");
        checks++;
        ack = await request(url, {
          method: "GET", headers: {
            "X-Workbench-Account": account, "X-Upload-Type": file.type, "X-Upload-Size": String(file.size),
          },
        });
        if (!ack || confirms(ack, file, start)) {
          if (checks >= 5) throw new InterruptedUpload("上传中断，请检查网络后继续上传。");
          if (!ack) continue;
          // Only the original boundary permits a smaller retry. Keep the new
          // ceiling for this file so a size-limited link doesn't fail every other PUT.
          cursor.partBytes = Math.max(1, Math.floor((end - start) / 2));
          cursor.limit = Math.max(64 * KiB, cursor.partBytes);
          cursor.unconfirmedEnd = undefined;
          continue;
        }
        if (!confirms(ack, file, end)) throw new RejectedPart("无法核对上传位置或结果，请重新选择文件。");
      } else {
        progress(false);
        const part = file.slice(start, end);
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await part.arrayBuffer()));
        if (!active()) throw new Error("已停止上传。");
        cursor.unconfirmedEnd = end;
        ack = await request(url, {
          method: "PUT", body: part, headers: {
            "X-Workbench-Account": account, "Content-Type": file.type,
            "X-Upload-SHA256": Array.from(hash, b => b.toString(16).padStart(2, "0")).join(""),
            "Content-Range": "bytes " + start + "-" + (end - 1) + "/" + file.size,
          },
        });
        if (!ack || !confirms(ack, file, end)) continue;
      }
      cursor.offset = end;
      cursor.unconfirmedEnd = undefined;
      if (end === file.size) {
        if (pending.get(file) === cursor) pending.delete(file);
        progress(false);
        return ack;
      }
      cursor.partBytes = Math.min(cursor.limit, Date.now() - started > 4000 ? 128 * KiB : cursor.partBytes * 2);
      checks = 0;
    }
  } catch (error) {
    if (error instanceof RejectedPart && pending.get(file) === cursor) pending.delete(file);
    throw error;
  }
  throw new Error("文件读取失败。");
}
