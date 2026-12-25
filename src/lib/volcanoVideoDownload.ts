import { accountFetch } from "./accountFetch";

const FIRST_BYTES = 128 * 1024;
const PART_BYTES = 512 * 1024;
const RECOVERY_BYTES = 64 * 1024;
const MAX_BYTES = 750 * 1024 * 1024; // Same bound as the result store.
const IDLE_MS = 20_000;
type Part = { next: number; end: number; chunks: BlobPart[] };
type Progress = (percent: number, retrying: boolean) => void;

export class InvalidVideoDownload extends Error {}

export function videoMediaPath(id: string, canvasId?: string) {
  const collection = canvasId ? "canvases/" + encodeURIComponent(canvasId) + "/exports" : "tasks";
  return "/workbench/volcano-video/" + collection + "/" + encodeURIComponent(id) + "/media";
}

// In-memory only. Each part retains its own cursor, even if a stream ends
// inside the requested range. Only join parts from the same file version.
export class VideoDownload {
  readonly url: string;
  private etag = "";
  private total = 0;
  private received = 0;
  private requestBytes = PART_BYTES;
  private parts: Part[] = [{next: 0, end: FIRST_BYTES - 1, chunks: []}];

  constructor(id: string, private account: string, canvasId?: string) {
    this.url = videoMediaPath(id, canvasId) + "?download=1";
  }

  async run(cancel: AbortSignal, report: Progress) {
    const stop = new AbortController();
    const signal = AbortSignal.any([cancel, stop.signal]);
    const percent = () => this.total ? Math.floor(this.received * 100 / this.total) : 0;

    const load = async (part: Part) => {
      let retries = 0;
      while (part.next <= part.end) {
        signal.throwIfAborted();
        const start = part.next;
        try {
          await this.read(part, signal, () => report(percent(), false));
          retries = 0;
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof InvalidVideoDownload) throw error;
          if (part.next > start) retries = 0;
          if (retries >= 3) throw error;
          // A weak connection may consistently drop large responses after
          // the same number of bytes. Shorten subsequent requests as well.
          this.requestBytes = RECOVERY_BYTES;
          report(percent(), true);
          await new Promise(resolve => setTimeout(resolve, 400 * 2 ** retries++));
        }
      }
      if (part.chunks.length !== 1 || !(part.chunks[0] instanceof Blob)) part.chunks = [new Blob(part.chunks)];
    };

    // Learn the size and validator with a small first request. Keep at most
    // two ranges in flight, and assemble in file order, not completion order.
    await load(this.parts[0]);
    if (this.parts.length === 1) {
      for (let start = FIRST_BYTES; start < this.total; start += PART_BYTES) {
        this.parts.push({next: start, end: Math.min(this.total, start + PART_BYTES) - 1, chunks: []});
      }
    }
    const queue = this.parts.filter(part => part.next <= part.end);
    const worker = async () => {
      for (let part = queue.shift(); part; part = queue.shift()) await load(part);
    };
    const workers = [worker(), worker()];
    try {
      await Promise.all(workers);
    } catch (error) {
      stop.abort();
      await Promise.allSettled(workers);
      throw error;
    }
    signal.throwIfAborted();
    const file = new Blob(this.parts.flatMap(part => part.chunks), {type: "video/mp4"});
    if (!this.total || file.size !== this.total) throw new InvalidVideoDownload("文件长度校验失败，请重新下载。");
    return file;
  }

  private async read(part: Part, signal: AbortSignal, progress: () => void) {
    const requestedEnd = Math.min(part.end, part.next + this.requestBytes - 1);
    const request = new AbortController();
    const idle = () => setTimeout(() => request.abort(), IDLE_MS);
    let timer = idle();
    try {
      const response = await accountFetch(this.url, {
        mode: "same-origin", redirect: "error", signal: AbortSignal.any([signal, request.signal]),
        headers: {
          "X-Workbench-Account": this.account,
          Range: "bytes=" + part.next + "-" + requestedEnd,
          ...(this.etag ? {"If-Range": this.etag} : {}),
        },
      });
      if ([401, 403, 412].includes(response.status)) throw new InvalidVideoDownload("请确认当前登录账号和视频权限。");
      if (response.status === 404) throw new InvalidVideoDownload("成片不存在或已过期，请刷新任务。");
      if ([408, 429].includes(response.status) || response.status >= 500) throw new Error("Temporary download failure");
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") || "");
      const etag = response.headers.get("etag");
      const total = Number(range?.[3]);
      // The proxy may cap a range. Validate the returned slice, then request
      // the rest of this part starting at the first byte we still need.
      const end = Number(range?.[2]);
      const length = response.headers.get("content-length");
      if (response.status !== 206 || !response.body || !range || !etag?.startsWith('"') ||
          !/^video\/mp4\b/i.test(response.headers.get("content-type") || "") ||
          !Number.isSafeInteger(total) || total < 1 || total > MAX_BYTES ||
          (this.etag && (etag !== this.etag || this.total !== total)) ||
          Number(range[1]) !== part.next || end > requestedEnd || end >= total || end < part.next ||
          (length !== null && Number(length) !== end - part.next + 1)) {
        throw new InvalidVideoDownload("无法核对文件版本或下载位置，请重新下载。");
      }
      this.etag = etag;
      this.total = total;
      part.end = Math.min(part.end, total - 1);
      const reader = response.body.getReader();
      while (true) {
        const {done, value} = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        if (!value.byteLength) continue;
        clearTimeout(timer);
        timer = idle();
        if (part.next + value.byteLength > end + 1) throw new InvalidVideoDownload("文件分段异常，请重新下载。");
        part.chunks.push(value);
        part.next += value.byteLength;
        this.received += value.byteLength;
        progress();
      }
      if (part.next <= end) throw new Error("Incomplete video range");
    } finally {
      clearTimeout(timer);
      request.abort();
    }
  }
}
