import type { LibraryAsset } from "./assetApi";
import type { VolcanoVideoCapabilities } from "./volcanoVideoApi";
import type { VideoDraft, VideoReference } from "./volcanoVideoDrafts";

export type VideoEstimate = { minMicroCny: number; maxMicroCny: number };

// Seedance output sizes for landscape/portrait, 4:3/3:4, square and ultrawide.
// https://docs.volcengine.com/docs/ark/create-video-generation-task-api
function pixelRange(model: string, resolution: string, ratio: string) {
  const sizes = resolution === "480p"
    ? [model === "doubao-seedance-2.5" ? 854 * 480 : 864 * 496, 752 * 560, 640 * 640, 992 * 432]
    : resolution === "720p" ? [1280 * 720, 1112 * 834, 960 * 960, 1470 * 630]
    : resolution === "1080p" ? [1920 * 1080, 1664 * 1248, 1440 * 1440, 2206 * 946] : null;
  if (!sizes) return null;
  if (ratio === "adaptive") return [Math.min(...sizes), Math.max(...sizes)];
  const index = [["16:9", "9:16"], ["4:3", "3:4"], ["1:1"], ["21:9"]].findIndex(group => group.includes(ratio));
  return index < 0 ? null : [sizes[index], sizes[index]];
}

export function referenceVideoDurations(references: VideoReference[], assets: LibraryAsset[]) {
  return references.filter(ref => ref.type === "video").map(ref => {
    if (!ref.assetId) return null; // External URL without library metadata.
    const asset = assets.find(candidate => candidate.id === ref.assetId);
    return asset?.kind === "video" && Number.isFinite(asset.durationSeconds) ? Number(asset.durationSeconds) : undefined;
  });
}

export function estimateVideo(draft: VideoDraft, caps: VolcanoVideoCapabilities, assets: LibraryAsset[]): VideoEstimate | null {
  const { model, resolution, duration, ratio, references } = draft;
  const pricing = caps.estimatePricing;
  const info = caps.models.find(item => item.id === model);
  if (!caps.configured || caps.provider !== "cme" || !info?.resolutions.includes(resolution) || !pricing) return null;
  if (duration !== -1 && (!Number.isInteger(duration) || duration < info.minDuration || duration > info.maxDuration)) return null;
  const pixels = pixelRange(model, resolution, ratio);
  const clips = referenceVideoDurations(references, assets);
  const rate = pricing.rates[model]?.[resolution]?.[clips.length ? 1 : 0];
  if (!pixels || !rate || clips.length > info.maxVideos) return null;
  let seconds = 0;
  for (const clip of clips) {
    if (clip == null || clip < 2 || clip > (info.maxReferenceVideoDuration ?? info.maxDuration)) return null;
    seconds += clip;
  }
  if (seconds > (info.maxTotalReferenceVideoDuration ?? info.maxDuration)) return null;

  // Preview only. Observed MoMA usage includes the first frame at 24 fps.
  // Approximate the minimum billable input for short clips and round the
  // combined reference duration. Reports always use provider completion_tokens.
  const payBps = pricing.payBps;
  function amount(output: number, area: number) {
    const input = clips.length ? Math.max(Math.round(seconds), Math.ceil(2 * output / 3)) : 0;
    const tokens = Math.round(((output + input) * 24 + 1) * area / 1024);
    return tokens * rate * payBps / 10000;
  }
  return {
    minMicroCny: amount(duration === -1 ? info.minDuration : duration, pixels[0]),
    maxMicroCny: amount(duration === -1 ? info.maxDuration : duration, pixels[1]),
  };
}

export function sumEstimates(items: (VideoEstimate | null)[]): VideoEstimate | null {
  if (!items.length) return null;
  const total = { minMicroCny: 0, maxMicroCny: 0 };
  for (const item of items) {
    if (!item) return null;
    total.minMicroCny += item.minMicroCny;
    total.maxMicroCny += item.maxMicroCny;
  }
  return total;
}
