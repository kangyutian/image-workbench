import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import ffmpegPath from "ffmpeg-static";
import ffprobePackage from "ffprobe-static";
import { renderVideoCanvas } from "./videoCanvasExport.mjs";

const execFileAsync = promisify(execFile);
const ffprobePath = ffprobePackage.path;

test("canvas export concatenates visible video and audio for clips with mixed audio", async () => {
  const root = await mkdtemp(join(tmpdir(), "video-canvas-export-"));
  const first = join(root, `${"a".repeat(32)}.mp4`);
  const second = join(root, `${"b".repeat(32)}.mp4`);
  const output = join(root, "result.mp4");
  try {
    await execFileAsync(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=blue:s=320x240:r=12", "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000", "-t", "1", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", first]);
    await execFileAsync(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=320x240:r=12", "-t", "1", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", second]);

    const rendered = await renderVideoCanvas({
      clips: [
        { taskId: "a".repeat(32), startSeconds: 0, endSeconds: 0.8 },
        { taskId: "b".repeat(32), startSeconds: 0, endSeconds: 0.8 },
      ],
      outputPath: output,
      root,
      ffmpegPath,
      ffprobePath,
      aspectRatio: "16:9",
    });
    const { stdout } = await execFileAsync(ffprobePath, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", output]);
    const probe = JSON.parse(stdout);
    assert.ok(probe.streams.some((stream) => stream.codec_type === "video"));
    assert.ok(probe.streams.some((stream) => stream.codec_type === "audio"));
    assert.equal(probe.streams.find((stream) => stream.codec_type === "video").width, 1280);
    assert.equal(probe.streams.find((stream) => stream.codec_type === "video").height, 720);
    assert.ok(Number(probe.format.duration) >= 1.5 && Number(probe.format.duration) <= 1.8);
    assert.equal(rendered.durationSeconds, 1.6);
    assert.ok(rendered.size > 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
