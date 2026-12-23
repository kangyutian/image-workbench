import { FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Download, ImagePlus, Loader2, Play, RefreshCw, Video, X } from "lucide-react";
import { listVideoReferences, uploadVideoReference as uploadVideoReferenceAsset, type LibraryAsset } from "./lib/assetApi";
import { VideoCanvasWorkspace } from "./VideoCanvasWorkspace";
import { VolcanoVideoKeyAdmin } from "./VolcanoVideoKeyAdmin";
import {
  cancelVolcanoVideoTask,
  createVolcanoVideoTask,
  deleteVideoTemplate,
  listVideoTemplates,
  loadVolcanoVideoCapabilities,
  loadVolcanoVideoTasks,
  retryVolcanoVideoTask,
  saveVideoTemplate,
  stageVolcanoVideoImage,
  updateVideoTemplate,
  type VolcanoVideoCapabilities,
  type VolcanoVideoImageUpload,
  type VolcanoVideoInput,
  type VolcanoVideoModelId,
  type VolcanoVideoStagedImage,
  type VolcanoVideoTask,
  type VideoTemplate,
} from "./lib/volcanoVideoApi";

const MAX_FIRST_FRAME_BYTES = 30 * 1024 * 1024;
type VideoReference = { type: "image" | "video" | "audio"; role?: "first_frame"; assetId?: string; url?: string; fileName?: string };
type VideoDraft = { id: string; model: VolcanoVideoModelId; prompt: string; ratio: string; resolution: string; duration: number; generateAudio: boolean; referenceImages: VolcanoVideoImageUpload[]; references: VideoReference[]; error?: string; uncertain?: boolean };

function readFirstFrameImage(file: File): Promise<VolcanoVideoImageUpload> {
  if (!file.type.startsWith("image/")) return Promise.reject(new Error("请选择图片文件。"));
  if (file.size <= 0 || file.size >= MAX_FIRST_FRAME_BYTES) return Promise.reject(new Error("参考图片必须大于 0 且小于 30MB。"));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("参考图片读取失败，请重新选择。"));
    reader.onload = () => {
      if (typeof reader.result !== "string" || !reader.result.startsWith("data:image/")) {
        reject(new Error("无法识别这张参考图片，请换一张图片后重试。"));
        return;
      }
      resolve({ fileName: file.name, mimeType: file.type, size: file.size, dataUrl: reader.result });
    };
    reader.readAsDataURL(file);
  });
}

function formatImageSize(size: number) {
  return size >= 1024 * 1024 ? `${(size / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;
}

function referenceVideoDurationError(
  model: VolcanoVideoModelId,
  references: VideoReference[],
  assets: LibraryAsset[],
  limits?: { label: string; maxReferenceVideoDuration?: number; maxTotalReferenceVideoDuration?: number },
) {
  const videoReferences = references.filter((reference) => reference.type === "video");
  if (!videoReferences.length) return "";
  const fallbackLimit = model.startsWith("doubao-seedance-2.5") ? 30 : 15;
  const maxSingle = limits?.maxReferenceVideoDuration || fallbackLimit;
  const maxTotal = limits?.maxTotalReferenceVideoDuration || fallbackLimit;
  const durations = videoReferences.map((reference) => {
    if (!reference.assetId) return null;
    const asset = assets.find((candidate) => candidate.id === reference.assetId);
    return asset?.kind === "video" && Number.isFinite(asset.durationSeconds) ? Number(asset.durationSeconds) : undefined;
  });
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

function statusLabel(status: VolcanoVideoTask["status"]) {
  return status === "queued" ? "排队中" : status === "running" ? "生成中" : status === "done" ? "已完成" : status === "cancelled" ? "已取消" : "失败";
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

export function VolcanoVideoWorkspace({ adminUsage }: { adminUsage?: ReactNode }) {
  const [capabilities, setCapabilities] = useState<VolcanoVideoCapabilities | null>(null);
  const [tasks, setTasks] = useState<VolcanoVideoTask[]>([]);
  const [model, setModel] = useState<VolcanoVideoModelId>("doubao-seedance-2.0");
  const [prompt, setPrompt] = useState("");
  const [ratio, setRatio] = useState("9:16");
  const [resolution, setResolution] = useState("720p");
  const [duration, setDuration] = useState(5);
  const [generateAudio, setGenerateAudio] = useState(true);
  const [referenceImages, setReferenceImages] = useState<VolcanoVideoImageUpload[]>([]);
  const [references, setReferences] = useState<VideoReference[]>([]);
  const [drafts, setDrafts] = useState<VideoDraft[]>([]);
  const [templates, setTemplates] = useState<VideoTemplate[]>([]);
  const [view, setView] = useState<"create" | "canvas" | "keys" | "usage">("create");
  const [canvasOpened, setCanvasOpened] = useState(false);
  const [readingImage, setReadingImage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState("");
  const [error, setError] = useState("");
  const [historyFilter, setHistoryFilter] = useState<"all" | "active" | "done" | "error">("all");
  const [hasLoadedTasks, setHasLoadedTasks] = useState(false);
  const [assetChoices, setAssetChoices] = useState<LibraryAsset[]>([]);
  const [mention, setMention] = useState<{ start: number; end: number; query: string } | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const firstFrameInputRef = useRef<HTMLInputElement | null>(null);
  const videoReferenceInputRef = useRef<HTMLInputElement | null>(null);

  const activeTasks = useMemo(() => tasks.some((task) => task.status === "queued" || task.status === "running"), [tasks]);
  const activeTaskCount = tasks.filter((task) => task.status === "queued" || task.status === "running").length;
  const visibleTasks = tasks.filter((task) => historyFilter === "all"
    || (historyFilter === "active" ? task.status === "queued" || task.status === "running" : task.status === historyFilter));
  const modelInfo = capabilities?.models.find((item) => item.id === model);
  const fallbackMaxDuration = model.startsWith("doubao-seedance-2.5") ? 30 : 15;
  const maxImages = modelInfo?.maxImages || 9;
  const maxVideos = modelInfo?.maxVideos || 3;
  const minDuration = modelInfo?.minDuration ?? 4;
  const maxDuration = modelInfo?.maxDuration ?? fallbackMaxDuration;
  const durationOptions = Array.from({ length: maxDuration - minDuration + 1 }, (_, index) => index + minDuration);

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
    setReferences(current => [...current, nextReference]);
    if (selection) {
      const index = references.filter(item => item.type === asset.kind).length + (asset.kind === "image" ? referenceImages.length : 0) + 1;
      const label = `@${asset.kind === "image" ? "图片" : "视频"}${index}`;
      setPrompt(current => current.slice(0, selection.start) + label + current.slice(selection.end));
      setMention(null);
      requestAnimationFrame(() => { const el = promptRef.current; if (el) { const cursor = selection.start + label.length; el.focus(); el.setSelectionRange(cursor, cursor); } });
    }
  }

  async function selectMention(asset: LibraryAsset) {
    if (!mention || readingImage || submitting) return;
    setReadingImage(true); setError("");
    try {
      addAssetReference(asset, mention);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "无法读取素材。"); }
    finally { setReadingImage(false); }
  }

  async function uploadVideoReference(file?: File) {
    if (!file) return;
    if (file.size <= 0 || file.size > 200 * 1024 * 1024) { setError("参考视频须大于 0 且不超过 200 MB。"); return; }
    if (!["video/mp4", "video/quicktime"].includes(file.type)) { setError("参考视频仅支持 MP4 或 MOV。"); return; }
    if (references.filter(item => item.type === "video").length >= maxVideos) { setError(`${modelInfo?.label || "当前模型"}最多支持 ${maxVideos} 个参考视频。`); return; }
    setReadingImage(true); setError("");
    try {
      const asset = await uploadVideoReferenceAsset(file);
      setAssetChoices(current => [asset, ...current.filter(item => item.id !== asset.id)]);
      addAssetReference(asset, null, [asset, ...assetChoices.filter(item => item.id !== asset.id)]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "参考视频上传失败。"); }
    finally { setReadingImage(false); }
  }

  async function useCanvasAssets(assets: LibraryAsset[], task: VolcanoVideoTask) {
    if (prompt.trim() || referenceImages.length || references.length) throw new Error("请先提交或加入当前编辑中的任务，再使用画布任务。");
    if (!capabilities?.models.some(model => model.id === task.input.model)) throw new Error("画布任务使用的模型当前不可用。");
    const imageCount = assets.filter(asset => asset.kind === "image").length;
    const videoCount = assets.filter(asset => asset.kind === "video").length;
    const targetModel = capabilities.models.find(item => item.id === task.input.model);
    if (imageCount > (targetModel?.maxImages || 9) || videoCount > (targetModel?.maxVideos || 3)) throw new Error("所选素材数量超过该任务模型的参考上限。");
    const nextReferences = assets.map(asset => ({ type: asset.kind, assetId: asset.id, fileName: asset.name }));
    const durationError = referenceVideoDurationError(task.input.model, nextReferences, assets, targetModel);
    if (durationError) throw new Error(durationError);
    setModel(task.input.model); setPrompt(task.input.prompt); setRatio(task.input.ratio);
    setResolution(task.input.resolution); setDuration(task.input.duration); setGenerateAudio(task.input.generateAudio);
    setReferenceImages([]);
    setReferences(nextReferences);
    setView("create");
  }

  async function refreshTasks() {
    const next = await loadVolcanoVideoTasks();
    setTasks(next);
    setHasLoadedTasks(true);
  }

  async function refreshCapabilities() {
    try {
      setCapabilities(await loadVolcanoVideoCapabilities());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法刷新火山视频配置。");
    }
  }

  useEffect(() => {
    let live = true;
    void Promise.all([loadVolcanoVideoCapabilities(), loadVolcanoVideoTasks()])
      .then(([nextCapabilities, nextTasks]) => {
        if (!live) return;
        setCapabilities(nextCapabilities);
        setTasks(nextTasks);
        setHasLoadedTasks(true);
      })
      .catch((cause) => {
        if (live) setError(cause instanceof Error ? cause.message : "无法载入火山官方视频任务。");
      })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, []);

  useEffect(() => { void listVideoTemplates().then(setTemplates).catch(() => undefined); }, []);

  async function saveTemplate(task: VolcanoVideoTask) {
    const name = window.prompt("请输入样片模板名称", "视频样片");
    if (name === null) return;
    if (!name.trim()) { setError("请填写样片名称。"); return; }
    setBusyTaskId(task.id); setError("");
    try { const item = await saveVideoTemplate(task.id, name.trim()); setTemplates(current => [item, ...current]); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "保存样片失败。"); }
    finally { setBusyTaskId(""); }
  }

  async function applyTemplate(template: VideoTemplate) {
    if (prompt.trim() || referenceImages.length || references.length) { setError("请先提交或加入当前编辑中的任务，再使用样片。"); return; }
    if (template.missingAssetCount) { setError(`样片有 ${template.missingAssetCount} 个素材不可访问，请联系创建者共享或重新上传。`); return; }
    const targetModel = capabilities?.models.find(item => item.id === template.settings.model);
    if (!targetModel) { setError("样片使用的模型当前不可用，请选择其他样片。"); return; }
    const templateReferences = template.references?.length ? template.references : template.assets.map(asset => ({ type: asset.kind, assetId: asset.id, fileName: asset.name }));
    if (templateReferences.filter(reference => reference.type === "image").length > targetModel.maxImages || templateReferences.filter(reference => reference.type === "video").length > targetModel.maxVideos || templateReferences.filter(reference => reference.type === "audio").length > targetModel.maxAudios) { setError("样片参考素材超过当前模型上限。"); return; }
    const durationError = referenceVideoDurationError(template.settings.model, templateReferences, [...assetChoices, ...template.assets], targetModel);
    if (durationError) { setError(durationError); return; }
    setError("");
    setModel(template.settings.model); setPrompt(template.settings.prompt); setRatio(template.settings.ratio);
    setResolution(template.settings.resolution); setDuration(template.settings.duration); setGenerateAudio(template.settings.generateAudio);
    setReferenceImages([]);
    setReferences(templateReferences);
  }

  async function changeTemplate(template: VideoTemplate, remove: boolean) {
    if (remove && !window.confirm(`删除样片“${template.name}”？`)) return;
    setBusyTaskId(template.id); setError("");
    try {
      if (remove) { await deleteVideoTemplate(template.id); setTemplates(current => current.filter(item => item.id !== template.id)); }
      else { const updated = await updateVideoTemplate(template.id, { shared: !template.shared }); setTemplates(current => current.map(item => item.id === updated.id ? updated : item)); }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "更新样片失败。"); }
    finally { setBusyTaskId(""); }
  }

  useEffect(() => {
    if (!activeTasks) return;
    const timer = window.setInterval(() => {
      void loadVolcanoVideoTasks().then(setTasks).catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [activeTasks]);

  useEffect(() => {
    const maxDuration = modelInfo?.maxDuration || fallbackMaxDuration;
    if (duration > maxDuration) setDuration(maxDuration);
    if (modelInfo?.resolutions && !modelInfo.resolutions.includes(resolution)) setResolution("720p");
  }, [modelInfo, fallbackMaxDuration, duration, resolution]);


  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!capabilities?.configured || submitting) return;
    const durationError = referenceVideoDurationError(model, references, assetChoices, modelInfo);
    if (durationError) { setError(durationError); return; }
    setSubmitting(true);
    setError("");
    try {
      const stagedImages: VolcanoVideoStagedImage[] = await Promise.all(referenceImages.map(stageVolcanoVideoImage));
      const input: VolcanoVideoInput = {
        model,
        prompt,
        ratio,
        resolution,
        duration,
        generateAudio,
        referenceImages: stagedImages,
        references,
      };
      const task = await createVolcanoVideoTask(input);
      setTasks((current) => [task, ...current.filter((item) => item.id !== task.id)]);
      setPrompt("");
      setReferenceImages([]);
      setReferences([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法创建视频任务。");
    } finally {
      setSubmitting(false);
    }
  }

  function addDraft() {
    if (!prompt.trim() && !references.length && !referenceImages.length) { setError("请先填写提示词或添加参考素材，再加入批量任务。"); return; }
    if (drafts.length >= 10) { setError("批量任务最多添加 10 条。"); return; }
    const durationError = referenceVideoDurationError(model, references, assetChoices, modelInfo);
    if (durationError) { setError(durationError); return; }
    setDrafts(current => [...current, { id: crypto.randomUUID(), model, prompt, ratio, resolution, duration, generateAudio, referenceImages: [...referenceImages], references: [...references] }]);
    setPrompt(""); setReferenceImages([]); setReferences([]); setError("");
  }

  function editDraft(draft: VideoDraft) {
    if (prompt.trim() || referenceImages.length || references.length) { setError("请先提交或加入当前编辑中的任务，再编辑其他任务。"); return; }
    setModel(draft.model); setPrompt(draft.prompt); setRatio(draft.ratio); setResolution(draft.resolution);
    setDuration(draft.duration); setGenerateAudio(draft.generateAudio); setReferenceImages(draft.referenceImages); setReferences(draft.references);
    setDrafts(current => current.filter(item => item.id !== draft.id));
  }

  async function submitDrafts() {
    if (!capabilities?.configured || submitting || !drafts.length) return;
    if (!window.confirm(`将提交 ${drafts.filter(item => !item.uncertain).length} 个视频任务，可能产生费用。确认批量提交？`)) return;
    setSubmitting(true); setError("");
    try {
      for (const draft of drafts.filter(item => !item.uncertain)) {
        const durationError = referenceVideoDurationError(draft.model, draft.references, assetChoices, capabilities?.models.find(item => item.id === draft.model));
        if (durationError) {
          setDrafts(current => current.map(item => item.id === draft.id ? { ...item, error: durationError } : item));
          continue;
        }
        let staged: VolcanoVideoStagedImage[];
        try { staged = await Promise.all(draft.referenceImages.map(stageVolcanoVideoImage)); }
        catch (cause) {
          const message = cause instanceof Error ? cause.message : "素材上传失败";
          setDrafts(current => current.map(item => item.id === draft.id ? { ...item, error: message } : item));
          continue;
        }
        try {
          const task = await createVolcanoVideoTask({ model: draft.model, prompt: draft.prompt, ratio: draft.ratio, resolution: draft.resolution, duration: draft.duration, generateAudio: draft.generateAudio, referenceImages: staged, references: draft.references });
          setTasks(current => [task, ...current.filter(item => item.id !== task.id)]);
          setDrafts(current => current.filter(item => item.id !== draft.id));
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "任务提交失败";
          // A lost response may still have created a billable task. Require manual review.
          const uncertain = cause instanceof TypeError;
          setDrafts(current => current.map(item => item.id === draft.id ? { ...item, error: uncertain ? "提交状态不明，请先刷新任务记录核对，再决定是否重新创建。" : message, uncertain } : item));
        }
      }
    } finally { setSubmitting(false); }
  }

  async function cancel(task: VolcanoVideoTask) {
    setBusyTaskId(task.id);
    setError("");
    try {
      const updated = await cancelVolcanoVideoTask(task.id);
      setTasks((current) => current.map((item) => item.id === updated.id ? updated : item));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法取消视频任务。");
    } finally {
      setBusyTaskId("");
    }
  }

  async function retry(task: VolcanoVideoTask) {
    setBusyTaskId(task.id);
    setError("");
    try {
      const updated = await retryVolcanoVideoTask(task.id);
      setTasks((current) => [updated, ...current.filter((item) => item.id !== updated.id)]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法重试视频任务。");
    } finally {
      setBusyTaskId("");
    }
  }

  return <section className="volcano-video-workspace">
    <header className="volcano-video-heading">
      <div><h1>火山官方视频</h1><p>用 Seedance 将提示词、参考图和参考视频生成新片段。</p></div>
    </header>

    <nav className="volcano-video-nav" aria-label="火山视频工作区">
      <button type="button" aria-pressed={view === "create"} onClick={() => { setView("create"); void refreshCapabilities(); }}>视频生成</button>
      <button type="button" aria-pressed={view === "canvas"} onClick={() => { setCanvasOpened(true); setView("canvas"); }}>视频画布</button>
      {adminUsage && <>
        <button type="button" aria-pressed={view === "keys"} onClick={() => setView("keys")}>密钥分配</button>
        <button type="button" aria-pressed={view === "usage"} onClick={() => setView("usage")}>账号用量</button>
      </>}
    </nav>
    {canvasOpened && <div hidden={view !== "canvas"}><VideoCanvasWorkspace onUseAssets={useCanvasAssets} /></div>}
    {view === "keys" && adminUsage && <VolcanoVideoKeyAdmin onChange={() => void refreshCapabilities()} />}
    {view === "usage" && adminUsage}

    <div className="volcano-video-create" hidden={view !== "create"}>
    {error && <div className="volcano-video-alert" role="alert"><AlertTriangle size={17} />{error}</div>}
    {!loading && capabilities && !capabilities.configured && <div className="volcano-video-setup" role="status">
      <AlertTriangle size={18} /><span>{capabilities.configurationMessage || "请联系管理员配置火山视频密钥。"}</span>
    </div>}
    <form className="panel volcano-video-form volcano-video-composer" onSubmit={submit}>
      <div className="field volcano-prompt-field"><div className="volcano-prompt-heading"><label htmlFor="volcano-prompt">提示词</label><small>{prompt.length}/2000</small></div><textarea id="volcano-prompt" ref={promptRef} value={prompt} disabled={readingImage} onChange={(event) => {
        const value = event.target.value; const cursor = event.target.selectionStart; setPrompt(value);
        const match = value.slice(0, cursor).match(/@([^\s@]{0,40})$/);
        if (!match || submitting) { setMention(null); return; }
        setMention({ start: cursor - match[0].length, end: cursor, query: match[1] });
        void listVideoReferences().then(items => setAssetChoices(items.filter(item => item.kind === "image" || item.kind === "video"))).catch(() => setAssetChoices([]));
      }} maxLength={2000} rows={5} placeholder="描述主体、镜头运动、节奏与氛围；输入 @ 引用已上传的图片或视频" />
        {mention && <div className="volcano-mention-list" role="listbox" aria-label="选择图片或视频素材">
          {assetChoices.filter(asset => asset.name.toLowerCase().includes(mention.query.toLowerCase())).slice(0, 10).map(asset => <button type="button" role="option" aria-selected="false" key={asset.id} disabled={readingImage || submitting} onClick={() => void selectMention(asset)}>{asset.name} · {asset.kind === "image" ? "图片" : "视频"} · {asset.shared ? "共享" : "个人"}</button>)}
          {!assetChoices.some(asset => asset.name.toLowerCase().includes(mention.query.toLowerCase())) && <span>没有匹配的图片或视频素材；请先上传或检查素材库权限。</span>}
          <button type="button" onClick={() => setMention(null)}>关闭</button>
        </div>}
      </div>
      <div className="volcano-video-settings">
        <h2>生成参数</h2>
        <label className="field"><span>模型</span><select value={model} onChange={(event) => {
          const next = event.target.value as VolcanoVideoModelId;
          const nextModel = capabilities?.models.find(item => item.id === next);
          setModel(next);
          if (nextModel && !nextModel.resolutions.includes(resolution)) setResolution("720p");
          if (nextModel && duration !== -1 && (duration < nextModel.minDuration || duration > nextModel.maxDuration)) {
            setDuration(Math.min(nextModel.maxDuration, Math.max(nextModel.minDuration, duration)));
          }
        }}>
        {(capabilities?.models || MODEL_IDS.map((id) => ({ id, label: id.replace("doubao-", "").replace(/-/g, " "), minDuration: 4, maxDuration: id.startsWith("doubao-seedance-2.5") ? 30 : 15, maxImages: id === "doubao-seedance-2.5" ? 30 : id === "doubao-seedance-2.5-flash" ? 10 : 9, maxVideos: id === "doubao-seedance-2.5" ? 10 : id === "doubao-seedance-2.5-flash" ? 5 : 3, maxAudios: id === "doubao-seedance-2.5" ? 10 : id === "doubao-seedance-2.5-flash" ? 5 : 3, maxReferenceVideoDuration: id.startsWith("doubao-seedance-2.5") ? 30 : 15, maxTotalReferenceVideoDuration: id.startsWith("doubao-seedance-2.5") ? 30 : 15, resolutions: id.endsWith("mini") || id.endsWith("flash") || id.endsWith("fast") ? ["480p", "720p"] : ["480p", "720p", "1080p"] }))).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <label className="field"><span>比例</span><select value={ratio} onChange={(event) => setRatio(event.target.value)}>
          {(capabilities?.ratios || Object.keys(RATIO_LABELS)).map((value) => <option key={value} value={value}>{RATIO_LABELS[value] || value}</option>)}
        </select></label>
        <label className="field"><span>时长</span><select value={duration} onChange={(event) => setDuration(Number(event.target.value))}>
          <option value={-1}>智能选择</option>{durationOptions.map((seconds) => <option key={seconds} value={seconds}>{seconds} 秒</option>)}
        </select></label>
        <label className="field"><span>分辨率</span><select value={resolution} onChange={(event) => setResolution(event.target.value)}>
          {(modelInfo?.resolutions || ["480p", "720p", "1080p"]).map((value) => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label className="volcano-audio-toggle"><input type="checkbox" checked={generateAudio} onChange={(event) => setGenerateAudio(event.target.checked)} /><span><strong>生成音频</strong><small>同步生成对白、音效和配乐</small></span></label>
        {!!capabilities?.unavailableModels?.length && <p className="volcano-video-catalog-note" role="status">上游暂未提供 {capabilities.unavailableModels.join("、")}。</p>}
      </div>
      <div className="volcano-video-references">
      <section className="volcano-video-image-field" aria-label="参考图片">
        <div className="volcano-video-image-heading"><div><strong>参考图片（{referenceImages.length + references.filter(item => item.type === "image").length}/{maxImages}）</strong><span>单张小于 30 MB，合计不超过 40 MB。</span></div>
          <input ref={firstFrameInputRef} type="file" accept="image/*" multiple hidden onChange={(event) => {
            const files = Array.from(event.target.files || []);
            event.currentTarget.value = "";
            if (!files.length) return;
            if (referenceImages.length + references.filter(item => item.type === "image").length + files.length > maxImages) { setError(`${modelInfo?.label || "当前模型"}最多支持 ${maxImages} 张参考图片。`); return; }
            if (referenceImages.reduce((sum, image) => sum + image.size, 0) + files.reduce((sum, file) => sum + file.size, 0) > 40 * 1024 * 1024) { setError("参考图片合计不能超过 40MB。"); return; }
            setReadingImage(true); setError("");
            void Promise.all(files.map(readFirstFrameImage)).then(images => setReferenceImages(current => [...current, ...images])).catch(cause => setError(cause instanceof Error ? cause.message : "参考图片读取失败。")).finally(() => setReadingImage(false));
          }} />
          <button className="secondary" type="button" disabled={readingImage || submitting || referenceImages.length + references.filter(item => item.type === "image").length >= maxImages} onClick={() => firstFrameInputRef.current?.click()}><ImagePlus size={16} />上传图片</button>
        </div>
        {referenceImages.map((image, index) => <div className="volcano-video-image-preview" key={index}>
          <img src={image.dataUrl} alt={`参考图片 ${index + 1}`} />
          <div><strong>图片{index + 1}：{image.fileName}</strong><span>{formatImageSize(image.size)}</span></div>
          <button className="ghost" type="button" disabled={submitting || readingImage} onClick={() => { if (/图片\s*\d+/.test(prompt)) { setError("请先删除提示词中的图片编号，再移除参考图，避免编号错位。"); return; } setReferenceImages(current => current.filter((_, i) => i !== index)); }} aria-label={`移除图片${index + 1}`}><X size={16} />移除</button>
        </div>)}
      </section>
      <section className="volcano-video-image-field" aria-label="参考视频">
        <div className="volcano-video-image-heading"><div><strong>参考视频（{references.filter(item => item.type === "video").length}/{maxVideos}）</strong><span>上传 MP4 或 MOV，用于参考动作、风格或镜头节奏；单个文件不超过 200 MB，单条及总时长受所选模型限制。</span></div>
          <input ref={videoReferenceInputRef} type="file" accept="video/mp4,video/quicktime,.mp4,.mov" hidden onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; void uploadVideoReference(file); }} />
          <button className="secondary" type="button" disabled={readingImage || submitting || references.filter(item => item.type === "video").length >= maxVideos} onClick={() => videoReferenceInputRef.current?.click()}><Video size={16} />上传视频</button>
        </div>
        {references.map((reference, index) => {
          const asset = assetChoices.find(item => item.id === reference.assetId);
          const referenceNumber = references.slice(0, index + 1).filter(item => item.type === reference.type).length + (reference.type === "image" ? referenceImages.length : 0);
          return <div className="volcano-video-image-preview" key={`${reference.assetId || reference.url}-${index}`}>
            {asset?.kind === "image" ? <img src={asset.url} alt={reference.fileName || "参考图片"} /> : asset?.kind === "video" ? <video src={asset.url} preload="metadata" controls /> : <span className="asset-reference-icon">{reference.type === "image" ? <ImagePlus size={18} /> : <Video size={18} />}</span>}
            <div><strong>@{reference.type === "image" ? `图片${referenceNumber}` : `视频${referenceNumber}`}：{reference.fileName || reference.url || "参考素材"}</strong><span>{reference.type === "video" && asset?.durationSeconds ? `${asset.durationSeconds.toFixed(1)} 秒` : "已加入参考"}</span></div>
            <button className="ghost" type="button" disabled={submitting || readingImage} onClick={() => {
              const label = `@${reference.type === "image" ? "图片" : reference.type === "video" ? "视频" : "音频"}${referenceNumber}`;
              if (prompt.includes(label)) { setError(`请先删除提示词中的“${label}”，再移除素材，避免编号错位。`); return; }
              setReferences(current => current.filter((_, at) => at !== index));
            }} aria-label="移除参考素材"><X size={16} />移除</button>
          </div>;
        })}
      </section>
      </div>
      <footer className="volcano-video-form-footer">
        <span>{drafts.length ? `${drafts.length} 个批量草稿` : ""}</span>
        <div>
          <button className="secondary" type="button" disabled={submitting || readingImage || drafts.length >= 10} onClick={addDraft}>加入批量任务</button>
          <button className="primary" type="submit" disabled={submitting || readingImage || !capabilities?.configured || (!prompt.trim() && !referenceImages.length && !references.length)}>
            {submitting ? <Loader2 className="spin" size={17} /> : <Play size={16} fill="currentColor" />}{submitting ? "提交中" : "开始生成"}
          </button>
        </div>
      </footer>
    </form>

    {templates.length > 0 && <section className="panel volcano-video-form" aria-label="样片模板">
      <div className="volcano-video-image-heading"><div><strong>样片模板</strong><span>选择样片后可修改提示词、参数和参考素材，再创建新任务。</span></div></div>
      {templates.map(template => <article className="volcano-video-image-preview" key={template.id}>
        <div><strong>{template.name}</strong><span>{template.owner} · {template.shared ? "团队共享" : "个人"}{template.missingAssetCount ? ` · ${template.missingAssetCount} 个素材不可用` : ""}</span></div>
        <button className="secondary" type="button" disabled={submitting || readingImage} onClick={() => void applyTemplate(template)}>使用样片</button>
        {template.canEdit && <><button className="secondary" type="button" disabled={busyTaskId === template.id} onClick={() => void changeTemplate(template, false)}>{template.shared ? "取消共享" : "共享"}</button><button className="ghost" type="button" disabled={busyTaskId === template.id} onClick={() => void changeTemplate(template, true)}>删除</button></>}
      </article>)}
    </section>}

    {drafts.length > 0 && <section className="panel volcano-video-form" aria-label="批量视频任务">
      <div className="volcano-video-image-heading"><div><strong>批量任务（{drafts.length}/10）</strong><span>每条任务保留各自的提示词、模型、参数和参考图。</span></div><button className="primary" type="button" disabled={submitting || !capabilities?.configured || !drafts.some(item => !item.uncertain)} onClick={() => void submitDrafts()}>{submitting ? "正在提交" : "批量提交"}</button></div>
      {drafts.map((draft, index) => <article className="volcano-video-image-preview" key={draft.id}>
        <div><strong>任务 {index + 1} · {draft.model} · {draft.duration} 秒 · {draft.referenceImages.length + draft.references.filter(item => item.type === "image").length} 张图 · {draft.references.filter(item => item.type === "video").length} 个视频参考</strong><span>{draft.prompt}</span>{draft.error && <span role="alert">{draft.error}</span>}</div>
        <button className="secondary" type="button" disabled={submitting || draft.uncertain} onClick={() => editDraft(draft)}>编辑</button>
        <button className="ghost" type="button" disabled={submitting} onClick={() => setDrafts(current => current.filter(item => item.id !== draft.id))}>移除</button>
      </article>)}
    </section>}

    <section className="volcano-video-history" aria-label="官方视频任务">
      <header>
        <div><h2>任务记录</h2><span>{tasks.length} 个任务{activeTasks ? ` · ${activeTaskCount} 个待完成` : ""} · 视频保留 30 天</span></div>
        <div className="volcano-history-controls">
          <select aria-label="筛选任务状态" value={historyFilter} onChange={(event) => setHistoryFilter(event.target.value as typeof historyFilter)}>
            <option value="all">全部状态</option><option value="active">待完成</option><option value="done">已完成</option><option value="error">失败</option>
          </select>
          <button className="icon-button" type="button" title="刷新任务" aria-label="刷新任务" onClick={() => void refreshTasks().catch((cause) => setError(cause instanceof Error ? cause.message : "刷新失败。"))}><RefreshCw size={17} /></button>
        </div>
      </header>
      {loading ? <div className="volcano-video-empty"><Loader2 className="spin" size={20} />正在载入任务</div> : !visibleTasks.length ? <div className="volcano-video-empty"><Video size={25} /><strong>{!hasLoadedTasks ? "任务记录暂不可用" : tasks.length ? "此状态下暂无任务" : "还没有官方视频任务"}</strong></div> : <div className="volcano-video-task-list">
        {visibleTasks.map((task) => <article className="panel volcano-video-task" key={task.id}>
          <div className="volcano-video-task-info">
            <div className="volcano-video-task-meta"><span className={`status-pill status-${task.status === "done" ? "done" : task.status === "error" ? "error" : task.status === "cancelled" ? "cancelled" : "running"}`}>{statusLabel(task.status)}</span><strong>{capabilities?.models.find(model => model.id === task.input.model)?.label || task.input.model}</strong><time>{formatDate(task.createdAt)}</time></div>
            <p className="volcano-video-task-prompt">{task.input.prompt}</p>
            {!!task.input.referenceImages?.length && <p className="volcano-video-task-image"><ImagePlus size={14} />参考图片：{task.input.referenceImages.map(image => image.fileName || "已上传").join("、")}</p>}
            {!!task.input.references?.length && <p className="volcano-video-task-image"><ImagePlus size={14} />引用素材：{task.input.references.map(reference => `${reference.type === "image" ? "图片" : reference.type === "video" ? "视频" : "音频"} · ${reference.fileName || "外部链接"}`).join("、")}</p>}
            {task.input.firstFrameImage && <p className="volcano-video-task-image"><ImagePlus size={14} />首帧图片：{task.input.firstFrameImage.fileName || "已上传"}</p>}
            <span className="volcano-video-task-settings">{RATIO_LABELS[task.input.ratio] || task.input.ratio} · {task.input.duration === -1 ? "智能时长" : `${task.input.duration} 秒`} · {task.input.resolution} · {task.input.generateAudio ? "有声" : "无声"}</span>
            {task.error && <p className="volcano-video-task-error">{task.error}</p>}
            {task.warning && <p className="volcano-video-task-warning">{task.warning}</p>}
            {task.providerUsage?.total_tokens && <small className="volcano-video-usage">本次用量 {task.providerUsage.total_tokens.toLocaleString()} tokens</small>}
            <div className="volcano-video-task-actions">
              {task.status === "done" && <button className="secondary" type="button" disabled={busyTaskId === task.id} onClick={() => void saveTemplate(task)}>保存为样片</button>}
              {(task.status === "queued" || task.status === "running") && <button className="secondary" type="button" disabled={busyTaskId === task.id} onClick={() => void cancel(task)}><X size={15} />取消</button>}
              {task.status === "error" && !task.submissionUncertain && (task.resumeAvailable || task.retryable !== false) && <button className="secondary" type="button" disabled={busyTaskId === task.id || activeTasks} onClick={() => void retry(task)}><RefreshCw size={15} />{task.resumeAvailable ? "恢复结果" : "重试"}</button>}
              {task.results[0]?.url && <a className="secondary" href={`${task.results[0].url}${task.results[0].url.includes("?") ? "&" : "?"}v=${encodeURIComponent(task.updatedAt || task.createdAt)}`} download><Download size={15} />下载视频</a>}
            </div>
          </div>
          {task.results[0]?.url ? <video className="volcano-video-player" src={`${task.results[0].url}${task.results[0].url.includes("?") ? "&" : "?"}v=${encodeURIComponent(task.updatedAt || task.createdAt)}`} controls preload="metadata" playsInline /> : <div className="volcano-video-output"><Video size={25} /><span>{task.status === "queued" ? "等待执行" : task.status === "running" ? "生成完成后显示预览" : "暂无视频结果"}</span></div>}
        </article>)}
      </div>}
    </section>
    </div>
  </section>;
}
