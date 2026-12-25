import { accountFetch } from "./accountFetch";
import type { LibraryAsset } from "./assetApi";
import type { VolcanoVideoStagedImage } from "./volcanoVideoApi";

export type UploadProgress = { percent: number; retrying: boolean };
type Receipt = { next: number; media?: VolcanoVideoStagedImage; asset?: LibraryAsset };
type Cursor = { id: string; account: string; offset: number; partBytes: number };
const pending = new WeakMap<File, Cursor>();
const KiB = 1024;
class RejectedPart extends Error {}
export class InterruptedUpload extends Error {}

// Retries are restricted to the identical file part, never a generation request.
// A draft retains its cursor for manual retry while the same File is in memory.
export async function uploadVideoFile(file: File, account: string, report?: (p: UploadProgress) => void,
  active: () => boolean = () => true): Promise<Receipt> {
  if (!account || !file.size) throw new Error("请确认登录账号并选择非空文件。");
  const prior = pending.get(file);
  const cursor = prior?.account === account ? prior :
    { id: crypto.randomUUID(), account, offset: 0, partBytes: 256 * KiB };
  pending.set(file, cursor);
  const url = "/workbench/volcano-video/uploads/" + cursor.id + "?name=" + encodeURIComponent(file.name);
  const progress = (retrying: boolean) => report?.({percent: Math.floor(cursor.offset * 100 / file.size), retrying});
  while (cursor.offset < file.size) {
    if (!active()) throw new Error("已停止上传。");
    progress(false);
    const end = Math.min(file.size, cursor.offset + cursor.partBytes);
    const part = file.slice(cursor.offset, end);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await part.arrayBuffer()));
    const headers = {
      "X-Workbench-Account": account, "Content-Type": file.type,
      "X-Upload-SHA256": Array.from(hash, b => b.toString(16).padStart(2, "0")).join(""),
      "Content-Range": "bytes " + cursor.offset + "-" + (end - 1) + "/" + file.size,
    };
    const started = Date.now();
    for (let retry = 0; ; retry++) {
      if (!active()) throw new Error("已停止上传。");
      try {
        const response = await accountFetch(url, {
          method:"PUT", headers, body:part, signal:AbortSignal.timeout(120_000), redirect:"error", mode:"same-origin",
        });
        const ack = await response.json().catch(() => null);
        if (!response.ok) {
          if ([408, 422, 429].includes(response.status) || response.status >= 500 || (response.status === 400 && !ack))
            throw new Error("分段传输暂时失败。");
          throw new RejectedPart(ack?.message || (response.status === 413 ? "上传文件过大。" : "上传失败（HTTP " + response.status + "）。"));
        }
        if (!ack) throw new Error("上传回执不完整。");
        if (ack.next !== end) throw new RejectedPart("无法确认上传位置，请重新选择文件。");
        if (end === file.size) {
          const item = file.type.startsWith("video/") ? ack.asset?.id : ack.media?.stagedUploadId;
          if (!item || (ack.asset || ack.media).size !== file.size) throw new RejectedPart("无法核对上传结果，请重新选择文件。");
          pending.delete(file);
          cursor.offset = end;
          progress(false);
          return ack;
        }
        cursor.offset = end;
        // Use larger parts only on a healthy connection. Never resize an unacknowledged part.
        cursor.partBytes = retry || Date.now() - started > 4000 ? 128 * KiB : Math.min(cursor.partBytes * 2, 1024 * KiB);
        break;
      } catch (error) {
        if (error instanceof RejectedPart) { pending.delete(file); throw error; }
        if (retry >= 4) throw new InterruptedUpload("上传中断，请检查网络后继续上传。");
        progress(true);
        await new Promise(resolve => setTimeout(resolve, 400 * 2 ** retry));
      }
    }
  }
  throw new Error("文件读取失败。");
}
