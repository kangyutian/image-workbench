import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Clock3, Download, FileVideo, ImagePlus, Loader2, Play, RefreshCcw, Trash2, UploadCloud, Wand2 } from "lucide-react";
import {
  analyzeVideoRemix,
  approveVideoRemixImage,
  confirmVideoRemixScript,
  createVideoRemix,
  editableShot,
  generateVideoRemixStoryboards,
  generateVideoRemixVideos,
  getVideoRemix,
  loadVideoRemixes,
  retryVideoRemixImage,
  retryVideoRemixVideo,
  saveVideoRemixScript,
  uploadVideoRemixProductImage,
  uploadVideoRemixSource,
} from "./lib/videoRemixApi";
import type { CreateVideoRemixInput, VideoRemixAspectRatio, VideoRemixImageModel, VideoRemixProject, VideoRemixShot, VideoRemixVideoModel } from "./videoRemixTypes";
import "./videoRemix.css";

const productUploadLabel = "正在上传产品参考图";
const steps = ["上传视频", "智能拆分", "分镜图确认", "生成视频", "结果预览", "下载素材"];
const imageModels: Array<{ id: VideoRemixImageModel; label: string }> = [
  { id: "gpt-image-2.5-sunburst", label: "GPT Image 2.5 Sunburst" },
  { id: "gpt-image-2", label: "Image 2" },
  { id: "nano-banana-2-fast", label: "Nano Banana 2 Fast" },
  { id: "nano-banana-2", label: "Nano Banana 2" },
  { id: "nano-banana-pro", label: "Nano Banana Pro" },
];
const videoModels: Array<{ id: VideoRemixVideoModel; label: string }> = [
  { id: "seedance-2-fast-image-to-video", label: "Seedance 2.0 Fast" },
  { id: "seedance-2-mini-image-to-video", label: "Seedance 2.0 Mini" },
  { id: "seedance-2-image-to-video", label: "Seedance 2.0" },
  { id: "kling-3-std-image-to-video", label: "Kling 3.0 Standard" },
  { id: "kling-3-pro-image-to-video", label: "Kling 3.0 Pro" },
];

function formatSeconds(value: number) {
  return `${Math.max(0, Number(value) || 0).toFixed(2).padStart(5, "0")}s`;
}

function projectStep(project: VideoRemixProject | undefined, viewStage: "storyboard" | "video") {
  if (!project?.sourceVideo) return 0;
  if (project.status === "analyzing" || needsAnalysis(project)) return 1;
  if (!project.scriptConfirmedAt) return 2;
  if (viewStage === "storyboard" && project.shots.some((shot) => shot.imageStatus !== "approved")) return 2;
  if (viewStage === "video" && project.shots.some((shot) => shot.videoStatus !== "done")) return 3;
  return viewStage === "video" ? 5 : 3;
}

function imageStatusLabel(status: VideoRemixShot["imageStatus"]) {
  return status === "approved" ? "已确认" : status === "ready" ? "待确认" : status === "queued" ? "排队中" : status === "running" ? "生成中" : status === "error" ? "失败" : "待生成";
}

function videoStatusLabel(status: VideoRemixShot["videoStatus"]) {
  return status === "done" ? "已完成" : status === "queued" ? "排队中" : status === "running" ? "生成中" : status === "error" ? "失败" : "待生成";
}

type ScriptDraft = Pick<VideoRemixProject, "title" | "overallScript" | "shots">;

function withDraft(project: VideoRemixProject, draft: ScriptDraft): VideoRemixProject {
  const shots = draft.shots.map(shot => {
    const latest = project.shots.find(item => item.id === shot.id);
    return latest ? { ...latest, ...editableShot(shot), sourceFrame: shot.sourceFrame } : shot;
  });
  return { ...project, ...draft, shots };
}

function needsPolling(project: VideoRemixProject) {
  return project.status === "analyzing" || project.status === "running" ||
    project.shots.some(shot => ["queued", "running"].includes(shot.imageStatus) || ["queued", "running"].includes(shot.videoStatus));
}

function needsAnalysis(project: VideoRemixProject) {
  return project.status === "error" || project.status === "uploaded" || !project.shots.length ||
    (!project.scriptConfirmedAt && !project.overallScript?.trim());
}

export function VideoRemixWorkspace() {
  const [projects, setProjects] = useState<VideoRemixProject[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, ScriptDraft>>({});
  const [viewStage, setViewStage] = useState<"storyboard" | "video">("storyboard");
  const [aspectRatio, setAspectRatio] = useState<VideoRemixAspectRatio>("9:16");
  const [imageModelId, setImageModelId] = useState<VideoRemixImageModel>("gpt-image-2.5-sunburst");
  const [videoModelId, setVideoModelId] = useState<VideoRemixVideoModel>("seedance-2-fast-image-to-video");
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [sourceDuration, setSourceDuration] = useState<number | null>(null);
  const [expandedShotId, setExpandedShotId] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const sourceInput = useRef<HTMLInputElement>(null);
  const productInput = useRef<HTMLInputElement>(null);
  const revision = useRef(0);

  const project = projects.find(item => item.id === selectedId);
  const draft = project && drafts[project.id];
  const current = project && draft ? withDraft(project, draft) : project;
  const step = projectStep(project, viewStage);
  const analyzing = current?.status === "analyzing";
  const analysisMissing = project && needsAnalysis(project);
  const canSave = Boolean(current?.overallScript?.trim() && current.shots.length && !busy);
  const approvedCount = current?.shots.filter((shot) => shot.imageStatus === "approved").length || 0;
  const allApproved = Boolean(current?.shots.length && approvedCount === current.shots.length);
  const videoDoneCount = current?.shots.filter((shot) => shot.videoStatus === "done").length || 0;

  function setDraftProject({ id, title, overallScript, shots }: VideoRemixProject) {
    setDrafts(items => ({ ...items, [id]: { title, overallScript, shots } }));
  }

  function replaceProject(next: VideoRemixProject) {
    setProjects(items => items.map(item => item.id === next.id ? next : item));
  }

  useEffect(() => {
    let cancelled = false;
    const initial = revision.current;
    void loadVideoRemixes().then(items => {
      if (cancelled) return;
      setProjects(existing => [...existing, ...items.filter(item => !existing.some(p => p.id === item.id))]);
      if (items[0] && initial === revision.current) selectProject(items[0], false);
    }).catch(cause => {
      if (!cancelled && initial === revision.current) setError(cause.message);
    });
    return () => { cancelled = true; revision.current++; };
  }, []);

  const polling = project && needsPolling(project);
  useEffect(() => {
    if (!selectedId || !polling || busy) return;
    const id = selectedId;
    const version = revision.current;
    let cancelled = false;
    let timer: number;
    async function refresh() {
      try {
        const fresh = await getVideoRemix(id);
        if (cancelled || version !== revision.current || fresh.id !== id) return;
        replaceProject(fresh);
        if (!needsPolling(fresh)) return;
      } catch {
        // A restarting server may be temporarily unreachable. Keep the last project visible.
      }
      if (!cancelled && version === revision.current) timer = window.setTimeout(refresh, 2000);
    }
    timer = window.setTimeout(refresh, 2000);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [selectedId, polling, busy]);

  function selectProject(next: VideoRemixProject, refresh = true) {
    const version = ++revision.current;
    setSelectedId(next.id);
    setSourceFile(null);
    setSourceDuration(null);
    setExpandedShotId(null);
    setAspectRatio(next.aspectRatio);
    setImageModelId(next.imageModelId);
    setVideoModelId(next.videoModelId);
    setViewStage(next.shots.some(shot => shot.videoStatus && shot.videoStatus !== "idle") ? "video" : "storyboard");
    setBusy("");
    setError("");
    if (refresh && !needsPolling(next)) {
      void getVideoRemix(next.id).then(fresh => {
        if (version === revision.current && fresh.id === next.id) replaceProject(fresh);
      }).catch(cause => { if (version === revision.current) setError(cause.message); });
    }
  }

  function startNewProject() {
    revision.current++;
    setSelectedId(null);
    setSourceFile(null);
    setSourceDuration(null);
    setExpandedShotId(null);
    setAspectRatio("9:16");
    setImageModelId("gpt-image-2.5-sunburst");
    setVideoModelId("seedance-2-fast-image-to-video");
    setViewStage("storyboard");
    setBusy("");
    setError("");
    if (sourceInput.current) sourceInput.current.value = "";
    if (productInput.current) productInput.current.value = "";
  }

  async function chooseSource(file: File) {
    const version = ++revision.current;
    setSourceFile(null);
    setSourceDuration(null);
    setError("");
    if (!["video/mp4", "video/webm", "video/quicktime"].includes(file.type)) { setError("视频仅支持 MP4、WebM 或 MOV 文件。"); return; }
    const url = URL.createObjectURL(file);
    try {
      const duration = await new Promise<number>((resolve, reject) => {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.onloadedmetadata = () => resolve(video.duration);
        video.onerror = () => reject(new Error("无法读取视频时长，请更换文件。"));
        video.src = url;
      });
      if (version !== revision.current) return;
      if (!Number.isFinite(duration) || duration <= 0 || duration > 20) { setError("视频时长必须在 20 秒以内。"); return; }
      setSourceFile(file);
      setSourceDuration(duration);
    } catch (uploadError) {
      if (version === revision.current) setError(uploadError instanceof Error ? uploadError.message : "视频无法读取。");
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // A selection change invalidates the entire chain, including follow-up paid requests.
  async function runAction(label: string, action: (isCurrent: () => boolean) => Promise<void>) {
    if (busy) return;
    const version = ++revision.current;
    const isCurrent = () => version === revision.current;
    setBusy(label);
    setError("");
    try {
      await action(isCurrent);
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error ? cause.message : "操作失败，请重试。");
    } finally {
      if (isCurrent()) setBusy("");
    }
  }

  function startProject() {
    if (!sourceFile) { setError("请先选择一个 20 秒以内的视频。"); return; }
    return runAction("正在上传视频", async isCurrent => {
      const input: CreateVideoRemixInput = { title: current?.title || "视频再生项目", aspectRatio, imageModelId, videoModelId };
      const created = await createVideoRemix(input);
      if (!isCurrent()) return;
      const uploaded = await uploadVideoRemixSource(created.id, sourceFile);
      if (!isCurrent()) return;
      setSelectedId(uploaded.id);
      setProjects(items => [uploaded, ...items.filter(item => item.id !== uploaded.id)]);
      setBusy("正在分析视频");
      const result = await analyzeVideoRemix(uploaded.id);
      if (isCurrent()) replaceProject(result);
    });
  }

  function retryAnalysis() {
    if (!current?.sourceVideo) return;
    return runAction("正在重新分析视频", async isCurrent => {
      const result = await analyzeVideoRemix(current.id);
      if (!isCurrent()) return;
      replaceProject(result);
      clearSavedDraft(current.id);
    });
  }

  function uploadProducts(files: File[]) {
    if (!current || !files.length) return;
    const available = Math.max(0, 5 - current.productImages.length);
    if (files.length > available) { setError(`最多再上传 ${available} 张产品参考图。`); return; }
    return runAction(productUploadLabel, async isCurrent => {
      for (const [index, file] of files.entries()) {
        try {
          const productImages = await uploadVideoRemixProductImage(current.id, file);
          if (!isCurrent()) return;
          setProjects(items => items.map(item => item.id === current.id ? { ...item, productImages } : item));
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : "产品图上传失败。";
          throw new Error(`已上传 ${index}/${files.length} 张，上传在「${file.name}」处停止。${message}`);
        }
      }
    });
  }

  function updateShot(shotId: string, changes: Partial<VideoRemixShot>) {
    if (!current) return;
    setDraftProject({ ...current, shots: current.shots.map((shot) => shot.id === shotId ? { ...shot, ...changes } : shot) });
  }

  function updateShots(shots: VideoRemixShot[]) {
    if (!current) return;
    setDraftProject({ ...current, shots: shots.map((shot, index) => ({ ...shot, order: index + 1 })) });
  }

  function addShot() {
    if (!current) return;
    if (current.shots.length >= 8) { setError("最多只能保留 8 个分镜。"); return; }
    const sourceDuration = current.sourceVideo?.durationSeconds || 20;
    const startSeconds = current.shots[current.shots.length - 1]?.endSeconds || 0;
    const endSeconds = Math.min(sourceDuration, startSeconds + Math.min(2, Math.max(0, sourceDuration - startSeconds)));
    if (endSeconds <= startSeconds) { setError("源视频已经没有可用时长，无法继续增加分镜。"); return; }
    const newShot: VideoRemixShot = {
      id: crypto.randomUUID(),
      order: current.shots.length + 1,
      startSeconds,
      endSeconds,
      sceneSummary: "新增镜头：请补充画面摘要。",
      imagePrompt: "沿用原视频的镜头逻辑，完整呈现上传的产品，不增加其他产品或服装。",
      videoPrompt: "保持镜头节奏自然，产品主体稳定，动作服务于商品展示。",
      sourceFrame: null,
      imageStatus: "idle",
      imageTaskId: "",
      imageResultUrl: "",
      imageError: "",
      imageApprovedAt: null,
      videoStatus: "idle",
      videoTaskId: "",
      videoResultUrl: "",
      videoError: "",
    };
    updateShots([...current.shots, newShot]);
  }

  function removeShot(shotId: string) {
    if (!current) return;
    if (current.shots.length <= 3) { setError("至少保留 3 个分镜。"); return; }
    updateShots(current.shots.filter((shot) => shot.id !== shotId));
  }

  function moveShot(shotId: string, direction: -1 | 1) {
    if (!current) return;
    const index = current.shots.findIndex((shot) => shot.id === shotId);
    const targetIndex = index + direction;
    if (index < 0 || targetIndex < 0 || targetIndex >= current.shots.length) return;
    const shots = [...current.shots];
    const first = shots[index];
    const second = shots[targetIndex];
    shots[index] = { ...second, startSeconds: first.startSeconds, endSeconds: first.endSeconds, sourceFrame: first.sourceFrame };
    shots[targetIndex] = { ...first, startSeconds: second.startSeconds, endSeconds: second.endSeconds, sourceFrame: second.sourceFrame };
    updateShots(shots);
  }

  function clearSavedDraft(id: string) {
    setDrafts(items => {
      if (!draft || items[id] !== draft) return items;
      const remaining = { ...items };
      delete remaining[id];
      return remaining;
    });
  }

  function runScriptAction(
    label: string,
    action?: (saved: VideoRemixProject, isCurrent: () => boolean) => Promise<VideoRemixProject | undefined>,
  ) {
    if (!current || busy) return;
    const saveFirst = !current.scriptConfirmedAt || Boolean(draft);
    if (saveFirst && !canSave) return;
    return runAction(saveFirst ? "正在保存脚本" : label, async isCurrent => {
      let saved = current;
      if (saveFirst) {
        const { title, overallScript, shots } = current;
        saved = await saveVideoRemixScript(current.id, { title, overallScript, shots });
        if (!isCurrent()) return;
        replaceProject(saved);
        clearSavedDraft(saved.id);
      }
      if (!action) return;
      setBusy(label);
      const result = await action(saved, isCurrent);
      if (isCurrent() && result) replaceProject(result);
    });
  }

  function confirmScript() {
    return runScriptAction("正在确认脚本", async (saved, isCurrent) => {
      const confirmed = await confirmVideoRemixScript(saved.id);
      if (!isCurrent()) return;
      replaceProject(confirmed);
      setBusy("正在创建分镜任务");
      return generateVideoRemixStoryboards(confirmed.id);
    });
  }

  function approveAllImages() {
    return runScriptAction("正在确认全部分镜", async (saved, isCurrent) => {
      for (const shot of saved.shots.filter(item => item.imageStatus === "ready")) {
        const result = await approveVideoRemixImage(saved.id, shot.id);
        if (!isCurrent()) return;
        replaceProject(result);
      }
      return undefined;
    });
  }

  function generateVideos() {
    return runScriptAction("正在创建视频任务", async (saved, isCurrent) => {
      const result = await generateVideoRemixVideos(saved.id);
      if (isCurrent()) setViewStage("video");
      return result;
    });
  }

  const titleLabel = current?.title || "视频再生项目";

  return <section className="video-remix-workspace">
    <header className="video-remix-heading">
      <div><p className="eyebrow">VIDEO REMIX</p><h1>{titleLabel}</h1><span>保留原视频的镜头逻辑，用你的产品重新生成独立视频片段。</span></div>
      <div className="video-remix-project-picker"><label htmlFor="remix-project">项目</label><select id="remix-project" value={current?.id || "new"} onChange={(event) => { if (event.target.value === "new") { startNewProject(); return; } const next = projects.find((item) => item.id === event.target.value); if (next) selectProject(next); }}><option value="new">新建视频再生项目</option>{projects.map((item) => <option value={item.id} key={item.id}>{item.title || item.id}</option>)}</select><button className="secondary" type="button" onClick={startNewProject}>新建任务</button></div>
    </header>

    <div className="video-remix-steps">{steps.map((label, index) => <div className={`video-remix-step ${index < step ? "complete" : ""} ${index === step ? "active" : ""}`} key={label}><span>{index < step ? <Check size={15} /> : index + 1}</span><strong>{label}</strong>{index < steps.length - 1 && <i />}</div>)}</div>

    {error && <div className="video-remix-error" role="alert">{error}</div>}
    {busy && <div className="video-remix-busy" role="status"><Loader2 className="spin" size={16} />{busy}</div>}

    {!current?.sourceVideo && <section className="video-remix-upload panel">
      <div className="video-remix-upload-copy"><span className="video-remix-upload-icon"><FileVideo size={30} /></span><div><p className="eyebrow">STEP 01 · SOURCE VIDEO</p><h2>上传需要再生的视频</h2><span>支持 MP4、WebM、MOV，视频时长不超过 20 秒。系统只分析画面，不处理原音频。</span></div></div>
      <div className="video-remix-settings"><label className="field"><span>画面比例</span><select value={aspectRatio} onChange={(event) => setAspectRatio(event.target.value as VideoRemixAspectRatio)}><option value="9:16">9:16 竖屏</option><option value="16:9">16:9 横屏</option><option value="1:1">1:1 方形</option></select></label><label className="field"><span>分镜图模型</span><select value={imageModelId} onChange={(event) => setImageModelId(event.target.value as VideoRemixImageModel)}>{imageModels.map((model) => <option value={model.id} key={model.id}>{model.label}</option>)}</select></label><label className="field"><span>视频模型</span><select value={videoModelId} onChange={(event) => setVideoModelId(event.target.value as VideoRemixVideoModel)}>{videoModels.map((model) => <option value={model.id} key={model.id}>{model.label}</option>)}</select></label></div>
      <div className="video-remix-file-row"><button className="secondary" type="button" disabled={Boolean(busy)} onClick={() => sourceInput.current?.click()}><UploadCloud size={17} />选择视频</button><input ref={sourceInput} type="file" accept="video/mp4,video/webm,video/quicktime" hidden onChange={(event) => { const file = event.target.files?.[0]; if (file) void chooseSource(file); event.currentTarget.value = ""; }} /><span>{sourceFile ? `${sourceFile.name} · ${sourceDuration?.toFixed(2)} 秒` : "尚未选择视频"}</span><button className="primary" type="button" disabled={!sourceFile || Boolean(busy)} onClick={() => void startProject()}><Wand2 size={17} />开始智能分析</button></div>
    </section>}

    {current?.sourceVideo && <>
      <div className="video-remix-project-settings"><span className="settings-label">项目设置</span><label>画面比例<select value={current.aspectRatio} disabled><option>{current.aspectRatio}</option></select></label><label>图像模型<select value={current.imageModelId} disabled><option>{imageModels.find((model) => model.id === current.imageModelId)?.label || current.imageModelId}</option></select></label><label>视频模型<select value={current.videoModelId} disabled><option>{videoModels.find((model) => model.id === current.videoModelId)?.label || current.videoModelId}</option></select></label><label>每段视频时长<select disabled><option>5 秒（固定）</option></select></label><span className="settings-note"><Clock3 size={17} />每个镜头输出独立 5 秒视频，不自动拼接</span></div>
      {!analyzing && analysisMissing && !busy && <div className="video-remix-analysis panel video-remix-analysis-error"><div><p className="eyebrow">STEP 02 · SMART ANALYSIS</p><h2>{current.status === "error" ? "视频分析失败" : "尚未生成脚本"}</h2><span>{current.error || "源视频已上传，请重新分析以获取脚本和分镜。"}</span></div><button className="secondary" type="button" disabled={Boolean(busy)} onClick={() => void retryAnalysis()}><RefreshCcw size={16} />重新分析</button></div>}
      {analyzing && <div className="video-remix-analysis panel"><Loader2 className="spin" size={28} /><div><p className="eyebrow">STEP 02 · SMART ANALYSIS</p><h2>正在拆解视频镜头</h2><span>提取关键帧并分析画面结构，完成后你可以手动修改脚本。</span></div></div>}
      {!analyzing && !analysisMissing && !current.scriptConfirmedAt && <fieldset disabled={Boolean(busy) && busy !== productUploadLabel} className="video-remix-script panel">
        <div className="video-remix-script-top"><div><p className="eyebrow">STEP 03 · SCRIPT REVIEW</p><h2>确认整体脚本与分镜</h2><span>先修改脚本，再上传你的产品参考图。只有确认后才会开始付费生成。</span></div><video controls preload="none" src={current.sourceVideo.previewUrl} /></div>
        <label className="field"><span>项目标题</span><input value={current.title} onChange={event => setDraftProject({ ...current, title: event.target.value })} /></label>
        <label className="field"><span>视频整体脚本</span><textarea value={current.overallScript} onChange={(event) => setDraftProject({ ...current, overallScript: event.target.value })} rows={4} /></label>
        <div className="video-remix-script-list-heading"><div><strong>分镜列表</strong><span>可新增、删除或调整顺序，保存后再确认脚本。</span></div><button className="secondary" type="button" disabled={current.shots.length >= 8 || Boolean(busy)} onClick={addShot}><ImagePlus size={16} />新增镜头</button></div>
        <div className="video-remix-script-shots">{current.shots.map((shot, shotIndex) => <article key={shot.id} className="video-remix-script-shot"><div><strong>{String(shot.order).padStart(2, "0")}</strong><span>{formatSeconds(shot.startSeconds)} – {formatSeconds(shot.endSeconds)}</span></div><textarea value={shot.sceneSummary} onChange={(event) => updateShot(shot.id, { sceneSummary: event.target.value })} rows={2} placeholder="镜头画面摘要" /><textarea value={shot.imagePrompt} onChange={(event) => updateShot(shot.id, { imagePrompt: event.target.value })} rows={3} placeholder="图像提示词" /><textarea value={shot.videoPrompt} onChange={(event) => updateShot(shot.id, { videoPrompt: event.target.value })} rows={2} placeholder="视频动作提示词" /><div className="video-remix-script-shot-actions"><button className="ghost" type="button" title="上移镜头" disabled={shotIndex === 0} onClick={() => moveShot(shot.id, -1)}><ArrowUp size={14} /></button><button className="ghost" type="button" title="下移镜头" disabled={shotIndex === current.shots.length - 1} onClick={() => moveShot(shot.id, 1)}><ArrowDown size={14} /></button><button className="ghost danger-ghost" type="button" title="删除镜头" disabled={current.shots.length <= 3} onClick={() => removeShot(shot.id)}><Trash2 size={14} />删除</button></div></article>)}</div>
        <div className="video-remix-product-upload"><div><strong>产品参考图</strong><span>最多 5 张，第一张作为主参考图</span></div><button className="secondary" type="button" disabled={Boolean(busy) || current.productImages.length >= 5} onClick={() => productInput.current?.click()}><ImagePlus size={16} />上传产品图</button><input ref={productInput} type="file" accept="image/*" multiple hidden onChange={event => { const files = Array.from(event.target.files || []); event.target.value = ""; void uploadProducts(files); }} /><div className="video-remix-product-thumbs">{current.productImages.map((image) => <img src={image.previewUrl} alt={image.fileName} key={image.mediaId} />)}</div></div>
        <div className="video-remix-script-actions"><button className="secondary" type="button" disabled={!canSave} onClick={() => void runScriptAction("正在保存脚本")}><RefreshCcw size={16} />保存脚本</button><button className="primary" type="button" disabled={current.productImages.length === 0 || !canSave} onClick={() => void confirmScript()}><Check size={16} />确认脚本并进入分镜</button></div>
      </fieldset>}
      {!analyzing && !analysisMissing && current.scriptConfirmedAt && <fieldset disabled={Boolean(busy)} className="video-remix-matrix panel">
        <div className="video-remix-matrix-top"><div><p className="eyebrow">{viewStage === "storyboard" ? "STEP 03 · STORYBOARD REVIEW" : "STEP 04 · VIDEO GENERATION"}</p><h2>{viewStage === "storyboard" ? "分镜生产矩阵" : "独立视频片段"}</h2><span>{viewStage === "storyboard" ? "逐镜头检查商品再生分镜图，修改提示词后可单独重试。" : "每个镜头生成一个独立的 5 秒视频片段。"}</span></div><div className="video-remix-matrix-actions">{viewStage === "video" && <button className="secondary" type="button" onClick={() => setViewStage("storyboard")}>返回分镜图</button>}{viewStage === "storyboard" && <><button className="secondary" type="button" disabled={!current.shots.some((shot) => shot.imageStatus === "ready") || Boolean(busy)} onClick={() => void approveAllImages()}><Check size={16} />确认全部分镜</button><button className="primary" type="button" disabled={!allApproved || Boolean(busy)} onClick={() => void generateVideos()}><Play size={16} />前往生成视频</button></>}</div></div>
        <div className="video-remix-matrix-settings"><span>镜头 / 时间</span><span>原视频关键帧</span><span>{viewStage === "storyboard" ? "商品再生分镜图" : "视频结果"}</span><span>{viewStage === "storyboard" ? "图像提示词" : "视频提示词"}</span><span>状态 / 操作</span></div>
        <div className="video-remix-shot-list">{current.shots.map((shot) => { const expanded = expandedShotId === shot.id; const imageStatus = imageStatusLabel(shot.imageStatus); const videoStatus = videoStatusLabel(shot.videoStatus); return <article className={`video-remix-shot-row ${expanded ? "expanded" : ""}`} key={shot.id}>
          <div className="video-remix-shot-main"><button className="shot-expand" aria-label="查看镜头详情" aria-expanded={expanded} type="button" onClick={() => setExpandedShotId(expanded ? null : shot.id)}>{expanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}</button><div className="shot-number"><strong>{String(shot.order).padStart(2, "0")}</strong><span>{formatSeconds(shot.startSeconds)} – {formatSeconds(shot.endSeconds)}</span><small>{shot.sceneSummary || "镜头画面"}</small></div><div className="shot-media original-frame">{shot.sourceFrame?.previewUrl ? <img loading="lazy" src={shot.sourceFrame.previewUrl} alt="原视频关键帧" /> : <FileVideo size={24} />}</div><div className="shot-media result-frame">{viewStage === "storyboard" ? shot.imageResultUrl ? <img loading="lazy" src={shot.imageResultUrl} alt="商品再生分镜图" /> : <div className="shot-media-empty"><Loader2 className={shot.imageStatus === "queued" || shot.imageStatus === "running" ? "spin" : ""} size={22} /><span>{imageStatus}</span></div> : shot.videoResultUrl ? <video controls preload="none" src={shot.videoResultUrl} /> : <div className="shot-media-empty"><Loader2 className={shot.videoStatus === "queued" || shot.videoStatus === "running" ? "spin" : ""} size={22} /><span>{videoStatus}</span></div>}</div><textarea aria-label={viewStage === "storyboard" ? "图像提示词" : "视频提示词"} value={viewStage === "storyboard" ? shot.imagePrompt : shot.videoPrompt} onChange={(event) => { if (viewStage === "storyboard") updateShot(shot.id, { imagePrompt: event.target.value }); else updateShot(shot.id, { videoPrompt: event.target.value }); }} rows={3} /><div className="shot-status-actions"><span className={`remix-status status-${viewStage === "storyboard" ? shot.imageStatus : shot.videoStatus}`}>{viewStage === "storyboard" ? imageStatus : videoStatus}</span>{viewStage === "storyboard" ? <>{shot.imageStatus === "ready" && <button className="ghost" type="button" onClick={() => void runScriptAction("正在确认分镜", saved => approveVideoRemixImage(saved.id, shot.id))}><Check size={14} />确认</button>}{shot.imageStatus === "approved" && <span className="status-confirmed"><Check size={14} />已确认</span>}<button className="ghost" type="button" onClick={() => void runScriptAction("正在重新生成本镜头", saved => retryVideoRemixImage(saved.id, shot.id))}><RefreshCcw size={14} />重新生成</button></> : <>{shot.videoStatus === "error" && <button className="ghost" type="button" onClick={() => void runScriptAction("正在重新生成视频", saved => retryVideoRemixVideo(saved.id, shot.id))}><RefreshCcw size={14} />重试视频</button>}{shot.videoResultUrl && <a className="ghost" href={shot.videoResultUrl} target="_blank" rel="noreferrer"><Download size={14} />下载</a>}</>}</div></div>
          {expanded && <div className="video-remix-shot-expanded"><div><strong>产品参考图（最多 5 张）</strong><span>仅重新生成当前镜头，不影响其他镜头。</span></div><div className="video-remix-product-thumbs">{current.productImages.map((image) => <img src={image.previewUrl} alt={image.fileName} key={image.mediaId} />)}</div><button className="primary" type="button" onClick={() => void runScriptAction("正在重新生成本镜头", saved => retryVideoRemixImage(saved.id, shot.id))}><RefreshCcw size={16} />重新生成本镜头</button></div>}
        </article>; })}</div>
        <footer className="video-remix-matrix-footer"><div><strong>{viewStage === "storyboard" ? `已确认 ${approvedCount} / ${current.shots.length} 个分镜` : `已完成 ${videoDoneCount} / ${current.shots.length} 个视频`}</strong><span>{viewStage === "storyboard" ? "请检查每个镜头后确认，全部确认后才能进入视频生成。" : "视频片段独立生成，失败镜头可单独重试。"}</span></div>{viewStage === "storyboard" ? <button className="primary" type="button" disabled={!allApproved || Boolean(busy)} onClick={() => void generateVideos()}><Play size={16} />前往生成视频</button> : <div className="download-summary"><Download size={16} />每个镜头均可单独下载</div>}</footer>
      </fieldset>}
    </>}
  </section>;
}
