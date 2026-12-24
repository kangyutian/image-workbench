import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import ffmpegPath from "ffmpeg-static";
import { canUseVolcanoVideo, isVolcanoVideoTask } from "./volcanoVideoAccess.mjs";
import { RESULT_RETENTION_MS } from "./volcanoVideoResults.mjs";

const run = promisify(execFile);

// Separate read access to finished outputs only. Never grant access to the
// original task, references, canvas, template, costs or retry endpoints.
export function createVideoGallery({ root, taskStore, getUsers }) {
  function entry(task, viewer, owners) {
    if (!isVolcanoVideoTask(task) || task.status !== "done" || !task.accountId ||
        task.accountId === viewer.accountId || !/^[A-Za-z0-9_-]{1,100}$/.test(task.id) ||
        task.results?.[0]?.url !== "/workbench/volcano-video/tasks/" + task.id + "/media" ||
        !Number.isFinite(Date.parse(task.createdAt))) return null;
    const username = owners.get(task.accountId);
    if (!username || username !== task.owner) return null;
    const path = join(root, task.id + ".mp4");
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file?.isFile() || !file.size || Date.now() - file.mtimeMs > RESULT_RETENTION_MS) return null;
    return { path, version: file.mtimeMs, video: { id: task.id, username, createdAt: task.createdAt } };
  }
  const ownerNames = () => new Map(getUsers().map(user => [user.accountId, user.username]));

  return {
    list(viewer) {
      if (!canUseVolcanoVideo(viewer)) return [];
      const owners = ownerNames();
      return taskStore.list().map(task => entry(task, viewer, owners)?.video).filter(Boolean)
        .sort((a,b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
    },
    get(viewer, id) {
      return canUseVolcanoVideo(viewer) ? entry(taskStore.get(id), viewer, ownerNames()) : null;
    },
  };
}

// Bound both the in-memory JPEG cache and the number of simultaneous decoders.
// The route rechecks the viewer and original file before every cache read.
const posters = new Map();
const pending = new Map();
let queue = Promise.resolve();

export function galleryPoster({ path, version }) {
  const key = path + ":" + version;
  if (posters.has(key)) return posters.get(key);
  if (pending.has(key)) return pending.get(key);
  if (pending.size >= 64) throw new Error("Preview queue full");
  const job = queue.then(async () => {
    const { stdout } = await run(ffmpegPath, [
      "-nostdin", "-v", "error", "-threads", "1", "-ss", "0.25", "-i", path,
      "-map", "0:v:0", "-frames:v", "1", "-an", "-vf", "scale=400:400:force_original_aspect_ratio=decrease",
      "-threads", "1", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "4", "pipe:1",
    ], { encoding: "buffer", timeout: 8000, maxBuffer: 256 * 1024, windowsHide: true });
    if (!stdout.length) throw new Error("No preview");
    if (posters.size >= 96) posters.delete(posters.keys().next().value);
    posters.set(key, stdout);
    return stdout;
  }).finally(() => pending.delete(key));
  pending.set(key, job);
  queue = job.then(() => {}, () => {});
  return job;
}
