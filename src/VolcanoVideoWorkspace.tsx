import { FormEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, ChevronDown, ImagePlus, Loader2, Play, RefreshCw, Search, Video, X } from "lucide-react";
import { useVideoDownloads } from "./VolcanoVideoDownload";
import { listVideoReferences, type LibraryAsset } from "./lib/assetApi";
import { InterruptedUpload, uploadVideoFile, type UploadProgress } from "./lib/videoUploads";
import { formatVideoCost, PersonalCosts } from "./VolcanoCosts";
import { jumpToVideos, VolcanoTeamGallery } from "./VolcanoTeamGallery";
import { VideoCanvasWorkspace } from "./VideoCanvasWorkspace";
import {
  cancelVolcanoVideoTask,
  deleteVideoTemplate,
  listVideoTemplates,
  loadVolcanoVideoCapabilities,
  loadVolcanoVideoTasks,
  reconcileVolcanoVideoTask,
  retryVolcanoVideoTask,
  saveVideoTemplate,
  updateVideoTemplate,
  VolcanoVideoRequestError,
  type VolcanoVideoCapabilities,
  type VolcanoVideoModelId,
  type VolcanoVideoTask,
  type VideoTemplate,
} from "./lib/volcanoVideoApi";
import {
  newVideoDraft, numberedReferences, referenceError, referenceNames, renumberMentions, runVideoSubmission,
  type SubmissionAction, type VideoDraft, type VideoReference,
} from "./lib/volcanoVideoDrafts";
import { useVideoDraftStorage } from "./lib/useVideoDraftStorage";
import { estimateVideo, referenceVideoDurations, sumEstimates, type VideoEstimate } from "./lib/volcanoVideoEstimate";

function formatEstimate(estimate: VideoEstimate | null) {
  if (!estimate) return "暂无法估算";
  const min = formatVideoCost(estimate.minMicroCny);
  const max = formatVideoCost(estimate.maxMicroCny);
  return min === max ? min : `${min}–${max}`;
}

function quoteBreakdown(quote: NonNullable<ReturnType<typeof estimateVideo>>) {
  const min = Math.round(quote.minTokens).toLocaleString("zh-CN");
  const max = Math.round(quote.maxTokens).toLocaleString("zh-CN");
  const quantity = min === max ? min : `${min}–${max}`;
  return `约 ${quantity} tokens × ${formatVideoCost(quote.ratePerMillionMicroCny)}/百万 tokens`;
}

function TaskUsage({ task, canSeeCosts }: { task: VolcanoVideoTask; canSeeCosts: boolean }) {
  if (task.excludedFromBilling) return <small className="volcano-video-usage">测试期任务 · 不计入用量和费用</small>;
  const completion = task.providerUsage?.completion_tokens;
  const total = task.providerUsage?.total_tokens || completion;
  if (!total) return null;
  return <small className="volcano-video-usage">
    本次用量 {total.toLocaleString("zh-CN")} tokens
    {canSeeCosts && task.estimatedMicroCny != null && <>
      {!!completion && completion !== total && <> · 计费用量 {completion.toLocaleString("zh-CN")} tokens</>}
      {" · "}按返回用量估算 {formatVideoCost(task.estimatedMicroCny)}
    </>}
  </small>;
}

function LocalImage({ file, number }: { file: File; number: number }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return url ? <img src={url} alt={`参考图片 ${number}`} /> : null;
}

function formatImageSize(size: number) {
  return size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
}

function referenceCountError(draft: VideoDraft, limits?: VolcanoVideoCapabilities["models"][number]) {
  if (!limits) return "";
  const counts = { image: draft.referenceImages.length, video: 0, audio: 0 };
  for (const ref of draft.references) counts[ref.type]++;
  if (counts.image > limits.maxImages) return `${limits.label} 最多支持 ${limits.maxImages} 张参考图片，请移除多余图片或切换模型。`;
  if (counts.video > limits.maxVideos) return `${limits.label} 最多支持 ${limits.maxVideos} 个参考视频，请移除多余视频或切换模型。`;
  if (counts.audio > limits.maxAudios) return `${limits.label} 最多支持 ${limits.maxAudios} 段参考音频，请移除多余音频或切换模型。`;
  return "";
}

function referenceVideoDurationError(
  model: VolcanoVideoModelId,
  references: VideoReference[],
  assets: LibraryAsset[],
  limits?: { label: string; maxReferenceVideoDuration?: number; maxTotalReferenceVideoDuration?: number },
) {
  const durations = referenceVideoDurations(references, assets);
  if (!durations.length) return "";
  const fallbackLimit = model.startsWith("doubao-seedance-2.5") ? 30 : 15;
  const maxSingle = limits?.maxReferenceVideoDuration || fallbackLimit;
  const maxTotal = limits?.maxTotalReferenceVideoDuration || fallbackLimit;
  if (durations.some((duration) => duration === undefined)) return "参考视频时长无法读取，请重新上传该视频素材。";
  const knownDurations = durations.filter((duration): duration is number => duration !== null);
  if (knownDurations.some((duration) => duration < 2 || duration > maxSingle)) {
    return `${limits?.label || "当前模型"}单个参考视频时长须为 2–${maxSingle} 秒。`;
  }
  if (knownDurations.reduce((sum, duration) => sum + duration, 0) > maxTotal) {
    return `${limits?.label || "当前模型"}参考视频总时长不能超过 ${maxTotal} 秒。`;
  }
  return "";
}

const MODEL_IDS: VolcanoVideoModelId[] = ["doubao-seedance-2.0", "doubao-seedance-2.0-fast", "doubao-seedance-2.0-mini", "doubao-seedance-2.5", "doubao-seedance-2.5-flash"];
const RATIO_LABELS: Record<string, string> = {
  adaptive: "自动适配",
  "16:9": "16:9 横屏",
  "4:3": "4:3",
  "1:1": "1:1",
  "3:4": "3:4",
  "9:16": "9:16 竖屏",
  "21:9": "21:9 宽银幕",
};

function statusLabel({status, providerStatus, submissionUncertain, reviewClosedAt}: VolcanoVideoTask) {
  if (submissionUncertain) return reviewClosedAt ? "已人工核对" : "待核对";
  if (providerStatus === "succeeded" || providerStatus === "completed") {
    if (status === "running" || status === "queued") return "已生成 · 保存中";
    if (status === "error") return "已生成 · 保存失败";
  }
  return status === "queued" ? "排队中" : status === "running" ? "生成中" : status === "done" ? "已完成" : status === "cancelled" ? "已取消" : "失败";
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

function canRetryOrResume(task: VolcanoVideoTask) {
  return task.status === "error" && (task.resumeAvailable
    || (!task.submissionUncertain && !task.missingReferences && task.retryable !== false));
}

function isActiveTask(task: VolcanoVideoTask) {
  return task.status === "queued" || task.status === "running";
}

function matchesTask(task: VolcanoVideoTask, query: string) {
  if (!query) return true;
  const input = task.input;
  const matches = (value?: string) => value?.toLowerCase().includes(query);
  return matches(task.id) || matches(input.prompt) || matches(input.firstFrameImage?.fileName)
    || input.referenceImages?.some(image => matches(image.fileName))
    || input.references?.some(reference => matches(reference.fileName));
}

function TaskPrompt({ text }: { text: string }) {
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = paragraph.current;
    if (!el || expanded) return;
    const measure = () => setClipped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);
  return <>
    <p ref={paragraph} className="volcano-video-task-prompt" data-expanded={expanded}>{text}</p>
    {(expanded || clipped) && <button type="button" className="video-prompt-toggle" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? "收起提示词" : "展开提示词"}<ChevronDown size={15}/></button>}
  </>;
}

function latestTask(current: VolcanoVideoTask, next: VolcanoVideoTask) {
  // Creation time cannot date a later acknowledgement that omits updatedAt.
  const change = next.updatedAt && current.updatedAt ? Date.parse(next.updatedAt) - Date.parse(current.updatedAt) : 0;
  if (change < 0) return current;
  if (!change && current.status !== next.status) {
    if (current.status === "done" || current.status === "cancelled") return current;
    if (current.status === "running" && next.status === "queued") return current;
  }
  return next;
}

function mergeHistory(current: VolcanoVideoTask[], incoming: VolcanoVideoTask[], written: Set<string>) {
  const previous = new Map(current.map(task => [task.id, task]));
  const rows = incoming.map(task => {
    const existing = previous.get(task.id);
    previous.delete(task.id);
    if (!existing) return task;
    return written.has(task.id) ? existing : latestTask(existing, task);
  });
  // A snapshot can predate a submission. Keep polling until we observe its outcome.
  const missing = [...previous.values()].filter(task => written.has(task.id) || isActiveTask(task));
  return [...missing, ...rows];
}

type WorkspaceProps = { draftScope: string; username:string; onShowCosts?:()=>void; adminUsage?: ReactNode; onManageKeys?: () => void };

export function VolcanoVideoWorkspace(props: WorkspaceProps) {
  return <AccountWorkspace key={props.draftScope} {...props} />;
}

function AccountWorkspace({ draftScope, username, adminUsage, onManageKeys, onShowCosts }: WorkspaceProps) {
  const [capabilities, setCapabilities] = useState<VolcanoVideoCapabilities | null>(null);
  const [tasks, setTasks] = useState<VolcanoVideoTask[]>([]);
  const [playingTask, setPlayingTask] = useState("");
  const downloadButton = useVideoDownloads(draftScope);
  const { state, update, storageError, retryStorage, active } = useVideoDraftStorage(draftScope);
  const [placeholder] = useState(() => newVideoDraft());
  const { editor, drafts } = state || { editor: placeholder, drafts: [] };
  const { model, prompt, ratio, resolution, duration, generateAudio, referenceImages, references } = editor;
  const [templates, setTemplates] = useState<VideoTemplate[]>([]);
  const [view, setView] = useState<"create" | "canvas" | "usage">("create");
  useEffect(() => {
    if (view !== "create") setPlayingTask("");
  }, [view]);
  const [canvasOpened, setCanvasOpened] = useState(false);
  const [readingImage, setReadingImage] = useState(false);
  const [upload, setUpload] = useState<(UploadProgress & { name: string }) | null>(null);
  const [interruptedVideo, setInterruptedVideo] = useState<File | null>(null);
  function showUpload(progress: UploadProgress, name: string) {
    if (active()) setUpload(progress.percent === 100 ? null : { ...progress, name });
  }
  const [capabilitiesError, setCapabilitiesError] = useState("");
  const capabilitiesRequest = useRef(0);
  const [history, setHistory] = useState({ loading: true, failures: 0, error: "" });
  const historyRequest = useRef<Set<string> | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyTemplate, setBusyTemplate] = useState(false);
  const [taskFeedback, setTaskFeedback] = useState<Record<string, {
    pending?: boolean; failed?: boolean; message?: string;
  }>>({});
  const [error, setError] = useState("");
  const [historyFilter, setHistoryFilter] = useState<"all" | "active" | "done" | "error" | "uncertain">("all");
  const [historyQuery, setHistoryQuery] = useState("");
  const [hasLoadedTasks, setHasLoadedTasks] = useState(false);
  const [assetChoices, setAssetChoices] = useState<LibraryAsset[]>([]);
  const [assetError, setAssetError] = useState("");
  const assetRequest = useRef(0);
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const mentionCaret = useRef<{ text: string; cursor: number } | null>(null);
  // Restore the caret during this edit's commit. Waiting a frame can overwrite a new selection.
  useLayoutEffect(() => {
    const pending = mentionCaret.current;
    mentionCaret.current = null;
    const el = promptRef.current;
    if (!pending || !el || el.value !== pending.text) return;
    el.focus();
    el.setSelectionRange(pending.cursor, pending.cursor);
  }, [editor]);
  const firstFrameInputRef = useRef<HTMLInputElement | null>(null);
  const videoReferenceInputRef = useRef<HTMLInputElement | null>(null);

  const activeTaskCount = tasks.filter(isActiveTask).length;
  const activeTasks = activeTaskCount > 0;
  const query = historyQuery.trim().toLowerCase();
  const filtering = !!query || historyFilter !== "all";
  function clearHistoryFilters() {
    setHistoryFilter("all");
    setHistoryQuery("");
  }
  const visibleTasks = tasks.filter(task => {
    if (!matchesTask(task, query)) return false;
    if (historyFilter === "all") return true;
    if (historyFilter === "active") return isActiveTask(task);
    if (task.submissionUncertain && !task.reviewClosedAt) return historyFilter === "uncertain";
    return task.status === historyFilter;
  });
  const modelInfo = capabilities?.models.find((item) => item.id === model);
  const fallbackMaxDuration = model.startsWith("doubao-seedance-2.5") ? 30 : 15;
  const maxImages = modelInfo?.maxImages ?? 9;
  const maxVideos = modelInfo?.maxVideos ?? 3;
  const locked = !state || submitting || readingImage || Boolean(editor.pending);
  const hasContent = Boolean(prompt.trim() || references.length || referenceImages.length);
  const numbered = numberedReferences(editor);
  const imageCount = referenceImages.length + references.filter(item => item.type === "image").length;
  const videoCount = references.filter(item => item.type === "video").length;
  const readyDrafts = drafts.filter(draft => !draft.pending);
  const needsUpload = editor.needsUpload && !referenceImages.length && !references.length;
  const minDuration = modelInfo?.minDuration ?? 4;
  const maxDuration = modelInfo?.maxDuration ?? fallbackMaxDuration;
  const durationOptions = Array.from({ length: maxDuration - minDuration + 1 }, (_, index) => index + minDuration);
  const canSeeCosts = Boolean(onShowCosts);
  const quoteConfig = canSeeCosts && capabilities?.configured && capabilities.provider === "cme" ? capabilities : null;
  const overLimit = referenceCountError(editor, modelInfo);
  const incomplete = needsUpload || !!overLimit || !!interruptedVideo;
  const quote = quoteConfig && !incomplete ? estimateVideo(editor, quoteConfig, assetChoices) : null;
  const payBps = quoteConfig?.estimatePricing?.payBps;
  const quoteNote = [
    videoCount ? "含视频输入" : "无视频输入",
    payBps && payBps < 10000 ? `已按 ${payBps / 1000} 折计算` : "",
    duration === -1 ? `智能时长 ${minDuration}–${maxDuration} 秒` : "",
    ratio === "adaptive" ? "自适应比例" : "",
    "以生成后用量为准",
  ].filter(Boolean).join(" · ");
  const draftQuotes = new Map(readyDrafts.map(draft => [draft.id, quoteConfig && estimateVideo(draft, quoteConfig, assetChoices)]));
  const batchEstimate = quoteConfig && readyDrafts.length
    ? `预估合计 ${formatEstimate(sumEstimates([...draftQuotes.values()]))}` : "";

  function changeEditor(changes: Partial<VideoDraft>) {
    void update(previous => ({
      ...previous,
      editor: { ...previous.editor, error: undefined, ...changes },
    }));
  }

  async function refreshAssets() {
    const request = ++assetRequest.current;
    try {
      const assets = await listVideoReferences();
      if (assetRequest.current !== request) return;
      setAssetChoices(assets.filter(item => item.kind === "image" || item.kind === "video"));
      setAssetError("");
    } catch {
      if (assetRequest.current === request) setAssetError("无法载入参考素材，请检查网络或素材库权限。");
    }
  }

  useEffect(() => {
    if (state && [editor, ...drafts].some(item => item.references.some(ref => ref.assetId))) void refreshAssets();
  }, [Boolean(state)]);

  function includeAssets(assets: LibraryAsset[]) {
    ++assetRequest.current;
    setAssetChoices(current => [...assets, ...current.filter(item => !assets.some(asset => asset.id === item.id))]);
  }

  function addAssetReference(asset: LibraryAsset, selection = mention, availableAssets = assetChoices) {
    if (asset.kind === "image") {
      const count = referenceImages.length + references.filter(item => item.type === "image").length;
      if (count >= maxImages) throw new Error(`${modelInfo?.label || "当前模型"}最多支持 ${maxImages} 张参考图片。`);
    } else {
      if (!["video/mp4", "video/quicktime"].includes(asset.mimeType)) throw new Error("视频参考仅支持 MP4 或 MOV 文件。");
      if (references.filter(item => item.type === "video").length >= maxVideos) throw new Error(`${modelInfo?.label || "当前模型"}最多支持 ${maxVideos} 个参考视频。`);
    }
    const nextReference: VideoReference = { type: asset.kind, assetId: asset.id, fileName: asset.name };
    if (asset.kind === "video") {
      const durationError = referenceVideoDurationError(model, [...references, nextReference], availableAssets, modelInfo);
      if (durationError) throw new Error(durationError);
    }
    const next = [...references, nextReference];
    if (!selection) { changeEditor({ references: next }); return; }
    const label = numberedReferences({ ...editor, references: next })[next.length - 1].label;
    const text = prompt.slice(0, selection.start) + label + prompt.slice(selection.end);
    if (text.length > 2000) throw new Error("插入素材后提示词超过 2000 字，请先精简。");
    mentionCaret.current = { text, cursor: selection.start + label.length };
    changeEditor({ references: next, prompt: text });
    setMention(null);
  }

  async function selectMention(asset: LibraryAsset) {
    if (!mention || locked) return;
    setReadingImage(true); setError("");
    try {
      addAssetReference(asset, mention);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "无法读取素材。"); }
    finally { setReadingImage(false); }
  }

  async function uploadVideoReference(file?: File) {
    if (!file || locked) return;
    if (file.size <= 0 || file.size > 200 * 1024 * 1024) { setError("参考视频须大于 0 且不超过 200 MB。"); return; }
    if (!["video/mp4", "video/quicktime"].includes(file.type)) { setError("参考视频仅支持 MP4 或 MOV。"); return; }
    if (references.filter(item => item.type === "video").length >= maxVideos) { setError(`${modelInfo?.label || "当前模型"}最多支持 ${maxVideos} 个参考视频。`); return; }
    setReadingImage(true); setError("");
    setInterruptedVideo(null);
    try {
      const { asset } = await uploadVideoFile(file, draftScope, p => showUpload(p, file.name), active);
      if (!active()) return;
      if (!asset) throw new Error("未收到视频素材信息，请重新上传。");
      includeAssets([asset]);
      addAssetReference(asset, null, [asset, ...assetChoices.filter(item => item.id !== asset.id)]);
    } catch (cause) {
      if (cause instanceof InterruptedUpload) setInterruptedVideo(file);
      setError(cause instanceof Error ? cause.message : "参考视频上传失败。");
    } finally { setReadingImage(false); setUpload(null); }
  }

  async function useCanvasAssets(assets: LibraryAsset[], task: VolcanoVideoTask) {
    if (locked || hasContent) throw new Error("请先提交或加入当前编辑中的任务，再使用画布任务。");
    if (!capabilities?.models.some(model => model.id === task.input.model)) throw new Error("画布任务使用的模型当前不可用。");
    const imageCount = assets.filter(asset => asset.kind === "image").length;
    const videoCount = assets.filter(asset => asset.kind === "video").length;
    const targetModel = capabilities.models.find(item => item.id === task.input.model);
    if (imageCount > (targetModel?.maxImages || 9) || videoCount > (targetModel?.maxVideos || 3)) throw new Error("所选素材数量超过该任务模型的参考上限。");
    const nextReferences = assets.map(asset => ({ type: asset.kind, assetId: asset.id, fileName: asset.name }));
    const durationError = referenceVideoDurationError(task.input.model, nextReferences, assets, targetModel);
    if (durationError) throw new Error(durationError);
    includeAssets(assets);
    changeEditor({ ...newVideoDraft(task.input), prompt: task.input.prompt, references: nextReferences });
    setView("create");
  }

  function acceptTask(task: VolcanoVideoTask) {
    historyRequest.current?.add(task.id);
    setTasks(current => current.some(item => item.id === task.id)
      ? current.map(item => item.id === task.id ? latestTask(item, task) : item)
      : [task, ...current]);
  }

  const refreshTasks = useCallback(async () => {
    if (historyRequest.current) return;
    // One read at a time. Only rows written during this read supersede its snapshot.
    const written = new Set<string>();
    historyRequest.current = written;
    setHistory(previous => ({ ...previous, loading: true }));
    try {
      const next = await loadVolcanoVideoTasks(draftScope);
      if (historyRequest.current !== written) return;
      setTasks(current => mergeHistory(current, next, written));
      setHasLoadedTasks(true);
      setHistory({ loading: false, failures: 0, error: "" });
    } catch (cause) {
      if (historyRequest.current !== written) return;
      const message = cause instanceof Error ? cause.message : "暂时无法读取任务记录。";
      setHistory(previous => ({ loading: false, failures: previous.failures + 1, error: message }));
    } finally {
      if (historyRequest.current === written) historyRequest.current = null;
    }
  }, [draftScope]);

  async function refreshCapabilities() {
    const request = ++capabilitiesRequest.current;
    try {
      const next = await loadVolcanoVideoCapabilities();
      if (request !== capabilitiesRequest.current) return;
      if (!Array.isArray(next?.models)) throw new Error("未收到有效的视频配置。");
      setCapabilities(next);
      setCapabilitiesError("");
    } catch (cause) {
      if (request === capabilitiesRequest.current) setCapabilitiesError(cause instanceof Error ? cause.message : "请稍后重试。");
    }
  }

  useEffect(() => {
    // Only start reads for a mount that survives Strict Mode's effect replay.
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      void refreshCapabilities();
      void refreshTasks();
    });
    return () => {
      live = false;
      capabilitiesRequest.current++;
      historyRequest.current = null;
    };
  }, [refreshTasks, canSeeCosts]);

  useEffect(() => {
    if (!activeTasks || history.loading) return;
    const delay = 5000 * 2 ** Math.min(history.failures, 3);
    const timer = window.setTimeout(refreshTasks, delay);
    return () => window.clearTimeout(timer);
  }, [activeTasks, history, refreshTasks]);

  useEffect(() => { void listVideoTemplates().then(setTemplates).catch(() => undefined); }, []);

  async function saveTemplate(task: VolcanoVideoTask) {
    const name = window.prompt("请输入样片模板名称", "视频样片");
    if (name === null) return;
    if (!name.trim()) {
      setTaskFeedback(prev => ({ ...prev, [task.id]: { failed: true, message: "请填写样片名称。" } }));
      return;
    }
    await runTaskAction(task.id, "正在保存样片…", "保存样片失败。", async () => {
      const item = await saveVideoTemplate(task.id, name.trim());
      setTemplates(current => [item, ...current]);
      return "已保存为样片「" + item.name + "」。";
    });
  }

  async function applyTemplate(template: VideoTemplate) {
    if (locked || hasContent) { setError("请先提交或加入当前编辑中的任务，再使用样片。"); return; }
    if (template.missingAssetCount) { setError(`样片有 ${template.missingAssetCount} 个素材不可访问，请联系创建者共享或重新上传。`); return; }
    const targetModel = capabilities?.models.find(item => item.id === template.settings.model);
    if (!targetModel) { setError("样片使用的模型当前不可用，请选择其他样片。"); return; }
    const templateReferences = template.references?.length ? template.references : template.assets.map(asset => ({ type: asset.kind, assetId: asset.id, fileName: asset.name }));
    if (templateReferences.filter(reference => reference.type === "image").length > targetModel.maxImages || templateReferences.filter(reference => reference.type === "video").length > targetModel.maxVideos || templateReferences.filter(reference => reference.type === "audio").length > targetModel.maxAudios) { setError("样片参考素材超过当前模型上限。"); return; }
    const durationError = referenceVideoDurationError(template.settings.model, templateReferences, [...assetChoices, ...template.assets], targetModel);
    if (durationError) { setError(durationError); return; }
    setError("");
    includeAssets(template.assets);
    changeEditor({ ...newVideoDraft(template.settings), prompt: template.settings.prompt, references: templateReferences });
  }

  async function changeTemplate(template: VideoTemplate, remove: boolean) {
    if (remove && !window.confirm(`删除样片“${template.name}”？`)) return;
    setBusyTemplate(true); setError("");
    try {
      if (remove) { await deleteVideoTemplate(template.id); setTemplates(current => current.filter(item => item.id !== template.id)); }
      else { const updated = await updateVideoTemplate(template.id, { shared: !template.shared }); setTemplates(current => current.map(item => item.id === updated.id ? updated : item)); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "更新样片失败。"); }
    finally { setBusyTemplate(false); }
  }

  function validationError(draft: VideoDraft) {
    const limits = capabilities?.models.find(item => item.id === draft.model);
    if (capabilities && !limits) return "当前账号无法使用此模型，请重新选择。";
    if (limits && (!limits.resolutions.includes(draft.resolution)
      || (draft.duration !== -1 && (draft.duration < limits.minDuration || draft.duration > limits.maxDuration)))) {
      return "当前模型不支持此时长或分辨率，请调整参数。";
    }
    if (draft.references.some(ref => ref.assetId && !assetChoices.some(asset => asset.id === ref.assetId && asset.kind === ref.type))) {
      return assetError || "参考素材不存在或无权访问，请刷新素材列表或重新上传。";
    }
    return referenceCountError(draft, limits) || referenceError(draft) || referenceVideoDurationError(draft.model, draft.references, assetChoices, limits);
  }

  function addDraft() {
    if (locked) return;
    if (!hasContent) { setError("请先填写提示词或添加参考素材，再加入批量任务。"); return; }
    if (drafts.length >= 10) { setError("批量任务最多添加 10 条。"); return; }
    const problem = validationError(editor);
    if (problem) { setError(problem); return; }
    void update(previous => ({ editor: newVideoDraft(editor), drafts: [...previous.drafts, editor] }));
    setMention(null);
    setError("");
  }

  function editDraft(draft: VideoDraft) {
    if (locked || draft.pending) return;
    if (hasContent) { setError("请先提交或加入当前编辑中的任务，再编辑其他任务。"); return; }
    void update(previous => ({ editor: draft, drafts: previous.drafts.filter(item => item.id !== draft.id) }));
    setError("");
  }

  function reuseSettings(task: VolcanoVideoTask) {
    if (locked || hasContent) { setError("请先将当前内容加入批量任务，再复用提示词和参数。"); return; }
    const next = { ...newVideoDraft(task.input), prompt: task.input.prompt, needsUpload: true };
    void update(previous => ({ ...previous, editor: next }));
    setError("");
    promptRef.current?.focus();
  }

  async function submitItems(items: VideoDraft[], action: SubmissionAction) {
    if (submitting || readingImage || !state || !items.length) return;
    if (action !== "check" && (!capabilities?.configured || storageError)) return;
    if (action === "replay" && !window.confirm("将按原编号和原参数重发。若此前未创建任务，本次可能产生费用，确认重发？")) return;
    setSubmitting(true);
    setMention(null);
    setError("");
    try {
      for (const draft of items) {
        if (!active()) break;
        let storageFailed = false;
        async function checkpoint(next: VideoDraft) {
          // Don't lock an unsent draft if persisting the pre-POST record fails.
          const beforePost = next.pending === "unknown" && !next.error;
          const saved = await update(previous => previous.editor.id === draft.id
            ? { ...previous, editor: next }
            : { ...previous, drafts: previous.drafts.map(item => item.id === draft.id ? next : item) }, beforePost);
          storageFailed = !saved;
          return saved;
        }
        const problem = action === "submit" && validationError(draft);
        if (problem) {
          if (!await checkpoint({ ...draft, error: problem })) break;
          continue;
        }
        const task = await runVideoSubmission(draft, action, checkpoint, active, draftScope, showUpload);
        setUpload(null);
        if (storageFailed || !active()) break;
        if (!task) continue;
        acceptTask(task);
        clearHistoryFilters();
        const saved = await update(previous => previous.editor.id === draft.id
          ? { ...previous, editor: newVideoDraft(draft) }
          : { ...previous, drafts: previous.drafts.filter(item => item.id !== draft.id) });
        if (!saved) break;
      }
    } finally {
      setUpload(null);
      setSubmitting(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!locked && hasContent && !incomplete) void submitItems([editor], "submit");
  }

  function submitDrafts() {
    const notice = batchEstimate ? `${batchEstimate}，以生成后用量为准` : "可能产生费用";
    if (window.confirm(`将提交 ${readyDrafts.length} 个视频任务，${notice}。确认批量提交？`)) {
      void submitItems(readyDrafts, "submit");
    }
  }

  function submissionNotice(draft: VideoDraft) {
    if (!draft.pending) return draft.error && <span role="alert">{draft.error}</span>;
    if (submitting && !draft.error) return null;
    return <div className="volcano-video-alert" role="alert">
      <div>提交状态待核对（编号 {draft.id}）。任务可能已创建，请勿重复提交。{draft.error}</div>
      <button className="secondary" type="button" disabled={submitting || readingImage} onClick={() => void submitItems([draft], "check")}>核对提交状态</button>
      {draft.id === editor.id && drafts.length < 10 && <button className="secondary" type="button" disabled={submitting || !!storageError}
        onClick={() => void update(previous => ({ editor: newVideoDraft(previous.editor), drafts: [...previous.drafts, previous.editor] }))}>
        保留待核对记录并新建
      </button>}
      {draft.pending === "absent" && <button className="secondary" type="button" disabled={submitting || readingImage || !capabilities?.configured || !!storageError} onClick={() => void submitItems([draft], "replay")}>按原编号重发</button>}
    </div>;
  }

  function addImages(files: File[]) {
    if (locked || !files.length) return;
    if (imageCount + files.length > maxImages) { setError(`${modelInfo?.label || "当前模型"}最多支持 ${maxImages} 张参考图片。`); return; }
    if (files.some(file => !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type))) {
      setError("参考图片仅支持 JPG、PNG、WebP 和 GIF。"); return;
    }
    if (files.some(file => file.size <= 0 || file.size >= 30 * 1024 * 1024)) {
      setError("请选择大于 0 且小于 30 MB 的图片。"); return;
    }
    const next = [...referenceImages, ...files];
    if (next.reduce((sum, file) => sum + file.size, 0) > 40 * 1024 * 1024) { setError("参考图片合计不能超过 40 MB。"); return; }
    const shifted = renumberMentions(prompt, "image", referenceImages.length + 1, files.length, imageCount);
    if (shifted === null || shifted.length > 2000) { setError("调整参考编号后提示词超过 2000 字，请先精简。"); return; }
    changeEditor({ referenceImages: next, prompt: shifted });
    setMention(null);
    setError("");
  }

  function removeReference(type: VideoReference["type"], number: number, index?: number) {
    const count = type === "image" ? imageCount : references.filter(item => item.type === type).length;
    const shifted = renumberMentions(prompt, type, number, -1, count);
    if (shifted === null) { setError(`请先删除提示词中的“@${referenceNames[type]}${number}”，再移除素材。`); return; }
    if (index === undefined) {
      changeEditor({
        prompt: shifted, referenceImages: referenceImages.filter((_, i) => i !== number - 1),
        staged: editor.staged.filter((_, i) => i !== number - 1),
      });
    } else changeEditor({ prompt: shifted, references: references.filter((_, i) => i !== index) });
    setMention(null);
    setError("");
  }

  function previews(type: VideoReference["type"]) {
    return numbered.filter(item => item.reference.type === type).map(({ reference, index, number, label }) => {
      const asset = assetChoices.find(item => item.id === reference.assetId && item.kind === type);
      const url = asset?.url || reference.url;
      return <div className="volcano-video-image-preview" key={`${reference.assetId || reference.url}-${index}`}>
        {url && type === "image" && <img src={url} alt={reference.fileName || "参考图片"} />}
        {view === "create" && url && type === "video" && <video src={url} preload="none" controls />}
        {view === "create" && url && type === "audio" && <audio src={url} preload="none" controls />}
        <div><strong>{label}：{reference.fileName || asset?.name || "外部链接"}</strong>
          <span>{!url ? "无法预览，请刷新素材列表或重新上传" : asset?.durationSeconds ? `${asset.durationSeconds.toFixed(1)} 秒` : "已加入参考"}</span>
        </div>
        <button className="ghost" type="button" disabled={locked} onClick={() => removeReference(type, number, index)} aria-label={`移除${label.slice(1)}`}><X size={16} />移除</button>
      </div>;
    });
  }

  async function runTaskAction(id: string, progress: string, failure: string, action: () => Promise<string | void>) {
    if (taskFeedback[id]?.pending) return;
    setTaskFeedback(prev => ({ ...prev, [id]: { pending: true, message: progress } }));
    try {
      const message = await action();
      setTaskFeedback(prev => ({ ...prev, [id]: { message: message || "" } }));
    } catch (cause) {
      const message = cause instanceof VolcanoVideoRequestError ? cause.message : failure;
      setTaskFeedback(prev => ({ ...prev, [id]: { failed: true, message } }));
    }
  }

  function cancel(task: VolcanoVideoTask) {
    return runTaskAction(task.id, "正在取消…", "无法确认取消结果，请刷新任务。", async () => {
      acceptTask(await cancelVolcanoVideoTask(task.id));
    });
  }

  function reconcile(id: string) {
    return runTaskAction(id, "正在核对上游状态…", "暂时无法核对上游状态，请检查网络后再试。", async () => {
      const result = await reconcileVolcanoVideoTask(id);
      acceptTask(result.task);
      if (historyFilter === "uncertain" && !result.task.submissionUncertain) clearHistoryFilters();
      return result.message;
    });
  }

  function retry(task: VolcanoVideoTask) {
    if (!canRetryOrResume(task)) return;
    const progress = task.resumeAvailable ? "正在恢复成片…" : "正在提交重试…";
    return runTaskAction(task.id, progress, "请求结果未确认，请先刷新任务，避免重复提交。", async () => {
      const result = await retryVolcanoVideoTask(task.id, draftScope);
      acceptTask(result);
      if (historyFilter === "error" || !matchesTask(result, query)) clearHistoryFilters();
    });
  }

  return <section className="volcano-video-workspace">
    <header className="volcano-video-heading">
      <div><h1>火山官方视频</h1><p>用 Seedance 将提示词、参考图和参考视频生成新片段。{capabilities?.provider && `当前服务：${capabilities.provider === "cme" ? "移动云 MoMA" : "火山方舟"}`}</p></div>
    </header>

    <nav className="volcano-video-nav" aria-label="火山视频工作区">
      <button type="button" aria-pressed={view === "create"} onClick={() => { setView("create"); void refreshCapabilities(); }}>视频生成</button>
      <button type="button" aria-pressed={view === "canvas"} onClick={() => { setCanvasOpened(true); setView("canvas"); }}>视频画布</button>
      {onManageKeys && <button type="button" onClick={onManageKeys}>管理密钥</button>}
      {adminUsage && <button type="button" aria-pressed={view === "usage"} onClick={() => setView("usage")}>账号用量</button>}
    </nav>
    {canvasOpened && <div hidden={view !== "canvas"}><VideoCanvasWorkspace visible={view === "canvas"} accountId={draftScope} onUseAssets={useCanvasAssets} /></div>}
    {view === "usage" && adminUsage}

    <div className="volcano-video-create" hidden={view !== "create"}>
      {onShowCosts && view==="create" && <PersonalCosts actor={draftScope} open={onShowCosts}
        revision={tasks.filter(task=>task.status==="done" || task.status==="error").map(task=>task.id+task.updatedAt).join(",")}/>}

    {error && <div className="volcano-video-alert" role="alert"><AlertTriangle size={17} />{error}</div>}
    {capabilitiesError && <div className="volcano-video-alert" role="alert">
      <AlertTriangle size={17} /><span>视频配置加载失败。{capabilitiesError}</span>
      <button type="button" className="secondary" onClick={() => void refreshCapabilities()}>重试加载</button>
    </div>}
    {capabilities && !capabilities.configured && <div className="volcano-video-setup" role="status">
      <AlertTriangle size={18} /><span>{capabilities.configurationMessage || "请联系管理员配置火山视频密钥。"}</span>
    </div>}
    {storageError && <div className="volcano-video-alert" role="alert">{storageError}
      <button type="button" className="secondary" disabled={submitting} onClick={retryStorage}>{state ? "重试保存" : "重试恢复"}</button>
    </div>}
    {!state && !storageError && <div role="status">正在恢复本账号的草稿…</div>}
    {assetError && <div className="volcano-video-alert" role="alert">{assetError}</div>}
    {(assetError || references.some(ref => ref.assetId && !assetChoices.some(asset => asset.id === ref.assetId))) &&
      <button type="button" className="secondary" onClick={() => void refreshAssets()}>刷新素材列表</button>}
    {state && <form className="panel volcano-video-form volcano-video-composer" onSubmit={submit}>
      <div className="field volcano-prompt-field"><div className="volcano-prompt-heading"><label htmlFor="volcano-prompt">提示词</label><small>{prompt.length}/2000</small></div><textarea id="volcano-prompt" ref={promptRef} value={prompt} disabled={locked} onChange={(event) => {
        const value = event.target.value; const cursor = event.target.selectionStart; changeEditor({ prompt: value });
        const match = value.slice(0, cursor).match(/@([^\s@]{0,40})$/);
        if (!match || submitting) { setMention(null); return; }
        setMention({ start: cursor - match[0].length, end: cursor, query: match[1] });
        if (!mention) void refreshAssets();
      }} maxLength={2000} rows={5} placeholder="描述主体、镜头运动、节奏与氛围；输入 @ 引用已上传的图片或视频" />
        {mention && <div className="volcano-mention-list" role="listbox" aria-label="选择图片或视频素材">
          {assetChoices.filter(asset => asset.name.toLowerCase().includes(mention.query.toLowerCase())).slice(0, 10).map(asset => <button type="button" role="option" aria-selected="false" key={asset.id} disabled={locked} onClick={() => void selectMention(asset)}>{asset.name} · {asset.kind === "image" ? "图片" : "视频"} · {asset.shared ? "共享" : "个人"}</button>)}
          {!assetChoices.some(asset => asset.name.toLowerCase().includes(mention.query.toLowerCase())) && <span>没有匹配的图片或视频素材；请先上传或检查素材库权限。</span>}
          <button type="button" onClick={() => setMention(null)}>关闭</button>
        </div>}
      </div>
      <div className="volcano-video-settings">
        <h2>生成参数</h2>
        {capabilities && !modelInfo && <p role="alert">此模型当前不可用，请重新选择。</p>}
        <label className="field"><span>模型</span><select disabled={locked} value={model} onChange={(event) => {
          const next = event.target.value as VolcanoVideoModelId;
          const nextModel = capabilities?.models.find(item => item.id === next);
          if (!nextModel) return;
          changeEditor({
            model: next,
            resolution: nextModel.resolutions.includes(resolution) ? resolution
              : nextModel.resolutions.includes("720p") ? "720p" : nextModel.resolutions[0],
            duration: duration === -1 ? -1 : Math.min(nextModel.maxDuration, Math.max(nextModel.minDuration, duration)),
          });
        }}>
        {capabilities && !modelInfo && <option value={model} disabled>{model}（不可用）</option>}
        {(capabilities?.models || MODEL_IDS.map((id) => ({ id, label: id.replace("doubao-", "").replace(/-/g, " "), minDuration: 4, maxDuration: id.startsWith("doubao-seedance-2.5") ? 30 : 15, maxImages: id === "doubao-seedance-2.5" ? 30 : id === "doubao-seedance-2.5-flash" ? 10 : 9, maxVideos: id === "doubao-seedance-2.5" ? 10 : id === "doubao-seedance-2.5-flash" ? 5 : 3, maxAudios: id === "doubao-seedance-2.5" ? 10 : id === "doubao-seedance-2.5-flash" ? 5 : 3, maxReferenceVideoDuration: id.startsWith("doubao-seedance-2.5") ? 30 : 15, maxTotalReferenceVideoDuration: id.startsWith("doubao-seedance-2.5") ? 30 : 15, resolutions: id.endsWith("mini") || id.endsWith("flash") || id.endsWith("fast") ? ["480p", "720p"] : ["480p", "720p", "1080p"] }))).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <label className="field"><span>比例</span><select disabled={locked} value={ratio} onChange={(event) => changeEditor({ ratio: event.target.value })}>
          {(capabilities?.ratios || Object.keys(RATIO_LABELS)).map((value) => <option key={value} value={value}>{RATIO_LABELS[value] || value}</option>)}
        </select></label>
        <label className="field"><span>时长</span><select disabled={locked} value={duration} onChange={(event) => changeEditor({ duration: Number(event.target.value) })}>
          <option value={-1}>智能选择</option>{durationOptions.map((seconds) => <option key={seconds} value={seconds}>{seconds} 秒</option>)}
        </select></label>
        <label className="field"><span>分辨率</span><select disabled={locked} value={resolution} onChange={(event) => changeEditor({ resolution: event.target.value })}>
          {(modelInfo?.resolutions || ["480p", "720p", "1080p"]).map((value) => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label className="volcano-audio-toggle"><input type="checkbox" checked={generateAudio} disabled={locked} onChange={(event) => changeEditor({ generateAudio: event.target.checked })} /><span><strong>生成音频</strong><small>同步生成对白、音效和配乐</small></span></label>
        {!!capabilities?.unavailableModels?.length && <p className="volcano-video-catalog-note" role="status">上游暂未提供 {capabilities.unavailableModels.join("、")}。</p>}
      </div>
      <div className="volcano-video-references">
      {needsUpload && <div role="alert">仅复用了提示词和参数。原素材已失效，请按提示词中的编号重新上传或选择参考素材。</div>}
      <section className="volcano-video-image-field" aria-label="参考图片">
        <div className="volcano-video-image-heading"><div><strong>参考图片（{imageCount}/{maxImages}）</strong><span>单张小于 30 MB，合计不超过 40 MB。</span></div>
          <input ref={firstFrameInputRef} type="file" accept="image/*" multiple hidden disabled={locked} onChange={event => {
            addImages(Array.from(event.currentTarget.files || []));
            event.currentTarget.value = "";
          }} />
          <button className="secondary" type="button" disabled={locked || imageCount >= maxImages} onClick={() => firstFrameInputRef.current?.click()}><ImagePlus size={16} />上传图片</button>
        </div>
        {referenceImages.map((image, index) => <div className="volcano-video-image-preview" key={index}>
          <LocalImage file={image} number={index + 1} />
          <div><strong>@图片{index + 1}：{image.name}</strong><span>{formatImageSize(image.size)}</span></div>
          <button className="ghost" type="button" disabled={locked} onClick={() => removeReference("image", index + 1)} aria-label={`移除图片${index + 1}`}><X size={16} />移除</button>
        </div>)}
        {previews("image")}
      </section>
      <section className="volcano-video-image-field" aria-label="参考视频">
        <div className="volcano-video-image-heading"><div><strong>参考视频（{videoCount}/{maxVideos}）</strong><span>上传 MP4 或 MOV，用于参考动作、风格或镜头节奏；单个文件不超过 200 MB，单条及总时长受所选模型限制。</span></div>
          <input ref={videoReferenceInputRef} type="file" accept="video/mp4,video/quicktime,.mp4,.mov" hidden disabled={locked} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void uploadVideoReference(file); }} />
          <button className="secondary" type="button" disabled={locked || videoCount >= maxVideos} onClick={() => videoReferenceInputRef.current?.click()}><Video size={16} />上传视频</button>
        </div>
        {interruptedVideo && <div className="video-download">
          <span>{interruptedVideo.name}</span>
          <button className="secondary" type="button" disabled={locked} onClick={() => void uploadVideoReference(interruptedVideo)}>继续上传</button>
          <button className="secondary" type="button" disabled={locked} onClick={() => { setInterruptedVideo(null); setError(""); }}>放弃上传</button>
        </div>}
        {previews("video")}
      </section>
      {references.some(ref => ref.type === "audio") && <section className="volcano-video-image-field" aria-label="参考音频">
        <strong>参考音频</strong>{previews("audio")}
      </section>}
      </div>
      {upload && <div className="video-download" role="status">
        <progress aria-label="素材上传进度" value={upload.percent} max={100} />
        <span>{upload.retrying ? "连接中断，正在续传" : "正在上传"} {upload.name} · {upload.percent}%</span>
      </div>}
      {submissionNotice(editor)}
      {overLimit && <p role="alert" className="volcano-video-task-error">{overLimit}</p>}
      <footer className="volcano-video-form-footer">
        <span>{drafts.length ? `${drafts.length} 个批量草稿 · ` : ""}{capabilities?.teamGallery && "成片和账号名将对所有已开通火山视频的同事可见。"}</span>
        {quoteConfig && !editor.pending && <output className="volcano-estimate" aria-label="本次预估费用" aria-live="polite" aria-atomic="true">
          <span>本次预估 <strong>{formatEstimate(quote)}</strong></span>
          {quote && <small>{quoteBreakdown(quote)}</small>}
          <small>{quote ? quoteNote : needsUpload ? "请先补充参考素材" : "请检查生成参数、单价和参考视频时长"}</small>
        </output>}
        <div>
          <button className="secondary" type="button" disabled={locked || incomplete || drafts.length >= 10} onClick={addDraft}>加入批量任务</button>
          <button className="primary" type="submit" disabled={locked || !!storageError || !capabilities?.configured || !modelInfo || !hasContent || incomplete}>
            {submitting ? <Loader2 className="spin" size={17} /> : <Play size={16} fill="currentColor" />}{submitting ? "提交中" : "开始生成"}
          </button>
        </div>
      </footer>
    </form>}

    {templates.length > 0 && <section className="panel volcano-video-form" aria-label="样片模板">
      <div className="volcano-video-image-heading"><div><strong>样片模板</strong><span>选择样片后可修改提示词、参数和参考素材，再创建新任务。</span></div></div>
      {templates.map(template => <article className="volcano-video-image-preview" key={template.id}>
        <div><strong>{template.name}</strong><span>{template.owner} · {template.shared ? "团队共享" : "个人"}{template.missingAssetCount ? ` · ${template.missingAssetCount} 个素材不可用` : ""}</span></div>
        <button className="secondary" type="button" disabled={locked} onClick={() => void applyTemplate(template)}>使用样片</button>
        {template.canEdit && <><button className="secondary" type="button" disabled={busyTemplate} onClick={() => void changeTemplate(template, false)}>{template.shared ? "取消共享" : "共享"}</button><button className="ghost" type="button" disabled={busyTemplate} onClick={() => void changeTemplate(template, true)}>删除</button></>}
      </article>)}
    </section>}

    {drafts.length > 0 && <section className="panel volcano-video-form" aria-label="批量视频任务">
      <div className="volcano-video-image-heading">
        <div><strong>批量任务（{drafts.length}/10）</strong><span>每条任务保留各自的提示词、模型、参数和参考图。</span></div>
        {batchEstimate && <output className="volcano-estimate" aria-label="批量预估费用" aria-live="polite">
          <strong>{batchEstimate}</strong><small>仅计入待提交的 {readyDrafts.length} 条任务</small>
        </output>}
        <button className="primary" type="button" disabled={submitting || readingImage || !!storageError || !capabilities?.configured || !readyDrafts.length} onClick={() => void submitDrafts()}>{submitting ? "正在提交" : "批量提交"}</button>
      </div>
      {drafts.map((draft, index) => <article className="volcano-video-image-preview volcano-batch-item" key={draft.id}>
        <div><strong>任务 {index + 1} · {capabilities?.models.find(item => item.id === draft.model)?.label || draft.model} · {draft.duration === -1 ? "智能时长" : `${draft.duration} 秒`} · {draft.resolution} · {draft.referenceImages.length + draft.references.filter(item => item.type === "image").length} 张图 · {draft.references.filter(item => item.type === "video").length} 个视频参考</strong><span>{draft.prompt}</span>{submissionNotice(draft)}</div>
        {quoteConfig && !draft.pending && <b className="volcano-draft-estimate">预估 {formatEstimate(draftQuotes.get(draft.id) ?? null)}</b>}
        <button className="secondary" type="button" disabled={locked || !!draft.pending} onClick={() => editDraft(draft)}>编辑</button>
        <button className="ghost" type="button" disabled={submitting || !!draft.pending} onClick={() => void update(previous => ({ ...previous, drafts: previous.drafts.filter(item => item.id !== draft.id) }))}>移除</button>
      </article>)}
    </section>}

    <section id="my-videos" tabIndex={-1} className="volcano-video-history" aria-label="官方视频任务">
      <header>
        <div><h2>我的任务</h2><span>当前账号 <strong>{username}</strong> · {tasks.length} 个任务{activeTasks ? ` · ${activeTaskCount} 个待完成` : ""} · 视频保留 30 天</span></div>
        <div className="volcano-history-controls">
          {capabilities?.teamGallery && <button className="secondary video-section-link" type="button"
            onClick={() => jumpToVideos("team-videos")}><ArrowDown size={15}/>查看团队成片</button>}
          <label className="video-history-search">
            <Search size={15} aria-hidden="true"/>
            <input type="search" aria-label="搜索我的任务" placeholder="提示词、素材名或任务编号"
              value={historyQuery} onChange={event => { setPlayingTask(""); setHistoryQuery(event.target.value); }}/>
          </label>
          <select aria-label="筛选任务状态" value={historyFilter} onChange={(event) => {
            setPlayingTask("");
            setHistoryFilter(event.target.value as typeof historyFilter);
          }}>
            <option value="all">全部状态</option><option value="active">待完成</option><option value="done">已完成</option><option value="uncertain">提交待核对</option><option value="error">失败或待恢复</option>
          </select>
          <button className="icon-button" type="button" title="刷新任务" aria-label="刷新任务" onClick={() => {
            if (!capabilities || capabilitiesError) void refreshCapabilities();
            void refreshTasks();
          }}><RefreshCw size={17} className={history.loading ? "spin" : ""} /></button>
        </div>
      </header>
      {filtering && <div className="video-filter-result">
        <span role="status">匹配 {visibleTasks.length} / {tasks.length} 个任务</span>
        <button className="ghost" type="button" onClick={clearHistoryFilters}><X size={14}/>清除筛选</button>
      </div>}
      {history.error && <div className="volcano-video-alert" role="alert">
        <AlertTriangle size={17} /><span>任务刷新失败。{history.error} {activeTasks ? "将自动重试查询。" : "请点击刷新任务重试。"}</span>
      </div>}
      {history.loading && !hasLoadedTasks && !tasks.length ? <div className="volcano-video-empty"><Loader2 className="spin" size={20} />正在载入任务</div> : !visibleTasks.length ? <div className="volcano-video-empty"><Video size={25} /><strong>{!hasLoadedTasks ? "任务记录暂不可用" : tasks.length ? "没有匹配的任务，请更换关键词或清除筛选" : "还没有官方视频任务"}</strong></div> : <div className="volcano-video-task-list">
        {visibleTasks.map((task) => {
          const feedback = taskFeedback[task.id];
          return <article className="panel volcano-video-task" key={task.id}>
            <div className="volcano-video-task-info">
              <div className="volcano-video-task-meta">
                <span className={`status-pill status-${task.submissionUncertain ? "queued" : task.status}`}>{statusLabel(task)}</span>
                <strong>{capabilities?.models.find(model => model.id === task.input.model)?.label || task.input.model}</strong>
                {Number.isFinite(Date.parse(task.createdAt)) && <time>{formatDate(task.createdAt)}</time>}
              </div>
              <TaskPrompt text={task.input.prompt} />
              {!!task.input.referenceImages?.length && <p className="volcano-video-task-image"><ImagePlus size={14} />参考图片：{task.input.referenceImages.map(image => image.fileName || "已上传").join("、")}</p>}
              {!!task.input.references?.length && <p className="volcano-video-task-image"><ImagePlus size={14} />引用素材：{task.input.references.map(reference => `${reference.type === "image" ? "图片" : reference.type === "video" ? "视频" : "音频"} · ${reference.fileName || "外部链接"}`).join("、")}</p>}
              {task.input.firstFrameImage && <p className="volcano-video-task-image"><ImagePlus size={14} />首帧图片：{task.input.firstFrameImage.fileName || "已上传"}</p>}
              <span className="volcano-video-task-settings">{RATIO_LABELS[task.input.ratio] || task.input.ratio} · {task.input.duration === -1 ? "智能时长" : `${task.input.duration} 秒`} · {task.input.resolution} · {task.input.generateAudio ? "有声" : "无声"}</span>
              {task.error && !task.submissionUncertain && <p className="volcano-video-task-error">{task.error}</p>}
              {task.reviewClosedAt && <p className="volcano-video-task-warning">管理员已于 {new Date(task.reviewClosedAt).toLocaleString("zh-CN")} 人工核对。未重新提交。</p>}
              {task.submissionUncertain && !task.reviewClosedAt && <p className="volcano-video-task-warning">
                {task.error || "尚未确认上游是否接单。"} 可能已计费，请勿重复提交。核对只查询原任务。任务编号 {task.id}
              </p>}
              {task.missingReferences && !task.submissionUncertain && <p className="volcano-video-task-warning">原参考素材已过期或不可访问。{task.resumeAvailable ? "恢复已有结果无需重新上传。" : "请复用提示词和参数并重新上传素材。"}</p>}
              {feedback?.message && <p className={feedback.failed ? "volcano-video-task-error" : "volcano-video-task-settings"}
                role={feedback.failed ? "alert" : "status"}>{feedback.message}</p>}
              {task.warning && !task.submissionUncertain && <p className="volcano-video-task-warning">{task.warning}</p>}
              <TaskUsage task={task} canSeeCosts={canSeeCosts} />
              <div className="volcano-video-task-actions">
                {task.status === "done" && <button className="secondary" type="button" disabled={feedback?.pending} onClick={() => void saveTemplate(task)}>保存为样片</button>}
                {(task.status === "queued" || task.status === "running") && <button className="secondary" type="button" disabled={feedback?.pending} onClick={() => void cancel(task)}><X size={15} />取消</button>}
                {task.missingReferences && !task.submissionUncertain && <button className="secondary" type="button" disabled={locked} onClick={() => reuseSettings(task)}>复用提示词和参数</button>}
                {task.submissionUncertain && !task.reviewClosedAt && <button className="secondary" type="button" disabled={feedback?.pending} onClick={() => void reconcile(task.id)}><RefreshCw size={15} />核对上游状态</button>}
                {canRetryOrResume(task) && <button className="secondary" type="button" disabled={feedback?.pending || (!task.resumeAvailable && activeTasks)} onClick={() => void retry(task)}><RefreshCw size={15} />{task.resumeAvailable ? "恢复结果" : "重试"}</button>}
              </div>
            </div>
            {!task.resultExpired && task.results[0]?.url ? <figure className="my-video-preview">
              {playingTask === task.id
                ? <video className="volcano-video-player" src={`${task.results[0].url}${task.results[0].url.includes("?") ? "&" : "?"}v=${encodeURIComponent(task.updatedAt || task.createdAt)}`} controls controlsList="nodownload" autoPlay playsInline />
                : <button type="button" className="volcano-video-player" aria-label="播放我的成片" onClick={() => setPlayingTask(task.id)}>
                    <img loading="lazy" alt="" src={`/workbench/volcano-video/tasks/${encodeURIComponent(task.id)}/poster?v=${encodeURIComponent(task.updatedAt || task.createdAt)}`}
                      onError={event => { event.currentTarget.hidden = true; }}/>
                    <span><Play size={17} fill="currentColor"/></span>
                  </button>}
              <figcaption>我的成片 · <strong>{username}</strong>
                {downloadButton(task.id, task.results[0].url, { personal: task.status === "done" })}
              </figcaption>
            </figure> : <div className="volcano-video-output"><Video size={25} /><span>{task.resultExpired ? "视频已过期" : task.status === "queued" ? "等待执行" : task.status === "running" ? "生成完成后显示预览" : "暂无视频结果"}</span></div>}
          </article>;
        })}
      </div>}
    </section>
    {capabilities?.teamGallery && view === "create" && <VolcanoTeamGallery account={draftScope}/>}
    </div>
  </section>;
}
