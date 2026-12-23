import {
  createVolcanoVideoTask, lookupVolcanoVideoSubmission, stageVolcanoVideoImage, VolcanoVideoRequestError,
  type VideoTemplate, type VolcanoVideoInput, type VolcanoVideoStagedImage, type VolcanoVideoTask,
} from "./volcanoVideoApi";

export type VideoReference = NonNullable<VolcanoVideoInput["references"]>[number];
export type VideoDraft = VideoTemplate["settings"] & {
  id: string;
  referenceImages: File[];
  references: VideoReference[];
  staged: VolcanoVideoStagedImage[];
  pending?: "unknown" | "absent";
  error?: string;
  needsUpload?: boolean;
};
export type SubmissionAction = "submit" | "check" | "replay";

export function newVideoDraft(settings?: VideoTemplate["settings"]): VideoDraft {
  return {
    id: crypto.randomUUID(), model: settings?.model ?? "doubao-seedance-2.0",
    ratio: settings?.ratio ?? "9:16", resolution: settings?.resolution ?? "720p",
    duration: settings?.duration ?? 5, generateAudio: settings?.generateAudio ?? true,
    prompt: "", referenceImages: [], references: [], staged: [],
  };
}

export const referenceNames = { image: "图片", video: "视频", audio: "音频" } as const;

// The provider sees all local images first, followed by library/URL references in input order.
export function numberedReferences(draft: VideoDraft) {
  const counts = { image: draft.referenceImages.length, video: 0, audio: 0 };
  return draft.references.map((reference, index) => {
    const number = ++counts[reference.type];
    return { reference, index, number, label: `@${referenceNames[reference.type]}${number}` };
  });
}

export function renumberMentions(prompt: string, type: VideoReference["type"], start: number, delta: number, last = Infinity) {
  let inUse = false;
  const shifted = prompt.replace(/((?:图片|视频|音频)\s*)(\d+)/g, (match, name: string, digits: string) => {
    const index = Number(digits);
    if (name.trim() !== referenceNames[type] || index < start || index > last) return match;
    if (delta < 0 && index === start) inUse = true;
    return name + (index + delta);
  });
  return inUse ? null : shifted;
}

export function referenceError(draft: VideoDraft) {
  if (draft.needsUpload && !draft.referenceImages.length && !draft.references.length) return "原任务的素材已失效，请重新上传参考素材。";
  const counts = { 图片: draft.referenceImages.length, 视频: 0, 音频: 0 };
  for (const ref of draft.references) counts[referenceNames[ref.type]]++;
  for (const [mention, name, digits] of draft.prompt.matchAll(/@(图片|视频|音频)\s*(\d+)/g)) {
    if (Number(digits) < 1 || Number(digits) > counts[name as keyof typeof counts]) {
      return `未找到 ${mention}，请补充对应素材或修改提示词中的编号。`;
    }
  }
  return "";
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("参考图片读取失败，请重新选择。"));
    reader.onload = () => {
      if (typeof reader.result !== "string" || !reader.result.startsWith("data:image/")) {
        reject(new Error("无法识别这张参考图片，请换一张图片后重试。"));
      } else resolve(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function diagnostic(cause: unknown) {
  if (cause instanceof TypeError) return "网络连接中断。";
  if (cause instanceof Error && ["AbortError", "TimeoutError"].includes(cause.name)) return "请求超时或被中断。";
  return cause instanceof Error ? cause.message : "请求失败。";
}

export async function runVideoSubmission(
  draft: VideoDraft,
  action: SubmissionAction,
  checkpoint: (next: VideoDraft) => Promise<boolean>,
  active: () => boolean = () => true,
  account?: string,
): Promise<VolcanoVideoTask | null> {
  if (!active()) return null;
  const conflict = async () => {
    await checkpoint({ ...draft, id:crypto.randomUUID(), staged:[], pending:undefined, error:"另一页面已用此编号提交不同内容。已保留本页草稿，请核对任务记录后再决定是否提交。" });
    return null;
  };
  let reason = "";
  if (action === "check") {
    if (!draft.pending) return null;
  } else {
    if (action === "replay" ? draft.pending !== "absent" : draft.pending) return null;
    // Stage in order so a failed upload never discards an earlier upload ID.
    while (draft.staged.length < draft.referenceImages.length) {
      const file = draft.referenceImages[draft.staged.length];
      try {
        const dataUrl = await readImage(file);
        if (!active()) return null;
        const media = await stageVolcanoVideoImage({ dataUrl, fileName: file.name, mimeType: file.type, size: file.size }, account);
        draft = { ...draft, staged: [...draft.staged, media], error: undefined };
      } catch (cause) {
        await checkpoint({ ...draft, error: `图片暂存失败，尚未提交任务。${diagnostic(cause)}` });
        return null;
      }
      if (!await checkpoint(draft) || !active()) return null;
    }

    // Freeze all fields before POST. A reload at any point after this write requires a lookup.
    const frozen: VideoDraft = { ...draft, pending: "unknown", error: undefined };
    if (!await checkpoint(frozen) || !active()) return null;
    const { model, prompt, ratio, resolution, duration, generateAudio, staged, references } = frozen;
    try {
      return await createVolcanoVideoTask({
        model, prompt, ratio, resolution, duration, generateAudio, referenceImages: staged, references,
      }, frozen.id, account);
    } catch (cause) {
      if (!active()) return null;
      if (cause instanceof VolcanoVideoRequestError && cause.status === 409 && /提交编号/.test(cause.message)) return conflict();
      if (cause instanceof VolcanoVideoRequestError && cause.status === 412 && action === "replay") {
        await checkpoint({ ...frozen, error:cause.message });
        return null;
      }
      if (cause instanceof VolcanoVideoRequestError && cause.status >= 400 && cause.status < 500
        && ![408, 409].includes(cause.status)) {
        const expired = cause.status === 400 && /暂存图片|重新上传参考图片/.test(cause.message);
        await checkpoint({
          ...frozen, pending: undefined, error: cause.message,
          ...(expired ? { id: crypto.randomUUID(), staged: [] } : {}),
        });
        return null;
      }
      reason = diagnostic(cause);
      draft = frozen;
    }
  }

  try {
    const { model, prompt, ratio, resolution, duration, generateAudio, staged, references } = draft;
    const data = JSON.stringify({ model, prompt, ratio, resolution, duration, generateAudio, referenceImages: staged, references, idempotencyKey:draft.id });
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
    const digest = Array.from(new Uint8Array(hash), byte=>byte.toString(16).padStart(2,"0")).join("");
    const task = await lookupVolcanoVideoSubmission(draft.id, account, digest);
    if (task) return task;
    await checkpoint({ ...draft, pending: "absent", error: `${reason}暂未查到此编号，可再次核对或按原编号重发。` });
  } catch (cause) {
    if (cause instanceof VolcanoVideoRequestError && cause.status === 409 && /提交编号/.test(cause.message)) return conflict();
    await checkpoint({ ...draft, pending: "unknown", error: `${reason}核对失败，${diagnostic(cause)}请稍后再次核对。` });
  }
  return null;
}
