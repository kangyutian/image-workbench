import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const FRAME_SIZE = Object.freeze({ "9:16": [720, 1280], "16:9": [1280, 720], "1:1": [720, 720] });
const EXPORT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

async function probeVideo(path, ffprobePath) {
  const { stdout } = await execFileAsync(ffprobePath, ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", path], { timeout: 60_000, maxBuffer: 1024 * 1024 });
  const parsed = JSON.parse(stdout);
  const duration = Number(parsed.format?.duration);
  if (!Array.isArray(parsed.streams) || !parsed.streams.some((stream) => stream.codec_type === "video") || !Number.isFinite(duration) || duration <= 0) throw new Error("有视频片段缺少有效画面或时长信息。");
  return { duration, hasAudio: parsed.streams.some((stream) => stream.codec_type === "audio") };
}

export async function renderVideoCanvas({ clips, outputPath, root, ffmpegPath, ffprobePath, aspectRatio = "9:16", timeoutMs = 20 * 60 * 1000 }) {
  if (!Array.isArray(clips) || clips.length === 0 || clips.length > 20) throw new Error("请在时间线上放入 1–20 个视频片段。");
  if (!FRAME_SIZE[aspectRatio]) throw new Error("画布比例无效。");
  if (!ffmpegPath || !ffprobePath) throw new Error("服务器缺少视频合成组件。");
  const width = FRAME_SIZE[aspectRatio][0];
  const height = FRAME_SIZE[aspectRatio][1];
  const probed = [];
  let totalSeconds = 0;
  for (const clip of clips) {
    const path = join(root, `${clip.taskId}.mp4`);
    if (!existsSync(path)) throw new Error("有视频片段文件已过期，请重新生成后再导出。");
    const info = await probeVideo(path, ffprobePath);
    const start = Number(clip.startSeconds);
    const end = Number(clip.endSeconds);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || start >= info.duration || end > info.duration + 0.12) throw new Error("有片段的剪辑范围超过了实际视频时长。");
    const safeEnd = Math.min(end, info.duration);
    const duration = safeEnd - start;
    totalSeconds += duration;
    probed.push({ taskId: clip.taskId, path, start, end: safeEnd, duration, hasAudio: info.hasAudio });
  }
  if (totalSeconds > 300) throw new Error("成片总时长不能超过 5 分钟，请缩短片段。");

  mkdirSync(root, { recursive: true, mode: 0o700 });
  const args = ["-y", "-hide_banner", "-loglevel", "error"];
  for (const clip of probed) args.push("-i", clip.path);
  const silenceIndices = new Map();
  let inputIndex = probed.length;
  for (let index = 0; index < probed.length; index += 1) {
    const clip = probed[index];
    if (!clip.hasAudio) {
      silenceIndices.set(index, inputIndex);
      args.push("-f", "lavfi", "-t", clip.duration.toFixed(3), "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
      inputIndex += 1;
    }
  }
  const filters = [];
  const concatInputs = [];
  for (let index = 0; index < probed.length; index += 1) {
    const clip = probed[index];
    filters.push(`[${index}:v:0]trim=start=${clip.start.toFixed(3)}:end=${clip.end.toFixed(3)},setpts=PTS-STARTPTS,fps=30,scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,format=yuv420p[v${index}]`);
    const audioInput = clip.hasAudio ? index : silenceIndices.get(index);
    const audioFilter = clip.hasAudio
      ? `[${audioInput}:a:0]atrim=start=${clip.start.toFixed(3)}:end=${clip.end.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,apad=pad_dur=${clip.duration.toFixed(3)},atrim=duration=${clip.duration.toFixed(3)},aformat=sample_fmts=fltp:channel_layouts=stereo[a${index}]`
      : `[${audioInput}:a:0]atrim=duration=${clip.duration.toFixed(3)},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${index}]`;
    filters.push(audioFilter);
    concatInputs.push(`[v${index}][a${index}]`);
  }
  filters.push(`${concatInputs.join("")}concat=n=${probed.length}:v=1:a=1[outv][outa]`);
  args.push("-filter_complex", filters.join(";"), "-map", "[outv]", "-map", "[outa]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-tag:v", "avc1", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-f", "mp4", outputPath);
  try {
    await execFileAsync(ffmpegPath, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    const details = String(error?.stderr || "").trim().split("\n").slice(-3).join(" ").slice(0, 500);
    throw new Error(details || "视频合成失败，请检查剪辑范围后重试。");
  }
  if (!existsSync(outputPath) || statSync(outputPath).size <= 0) throw new Error("视频合成没有生成结果文件。");
  return { durationSeconds: Number(totalSeconds.toFixed(3)), size: statSync(outputPath).size };
}

export function pruneVideoCanvasExports(root, { maxAgeMs = EXPORT_RETENTION_MS, now = Date.now() } = {}) {
  if (!root || !existsSync(root)) return 0;
  let removed = 0;
  for (const name of readdirSync(root)) {
    if (!/^[a-f0-9]{32}-[a-f0-9]{32}(?:\.tmp)?\.mp4$/.test(name)) continue;
    try {
      if (now - statSync(join(root, name)).mtimeMs > maxAgeMs) { unlinkSync(join(root, name)); removed += 1; }
    } catch { /* Ignore files removed by another worker. */ }
  }
  return removed;
}
