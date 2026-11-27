import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Download, ImagePlus, Loader2, Play, RefreshCw, Video, X } from "lucide-react";
import {
  cancelVolcanoVideoTask,
  createVolcanoVideoTask,
  loadVolcanoVideoCapabilities,
  loadVolcanoVideoTasks,
  retryVolcanoVideoTask,
  stageVolcanoVideoImage,
  type VolcanoVideoCapabilities,
  type VolcanoVideoImageUpload,
  type VolcanoVideoInput,
  type VolcanoVideoModelId,
  type VolcanoVideoStagedImage,
  type VolcanoVideoTask,
} from "./lib/volcanoVideoApi";

const MAX_FIRST_FRAME_BYTES = 30 * 1024 * 1024;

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

const MODEL_IDS: VolcanoVideoModelId[] = ["doubao-seedance-2.0", "doubao-seedance-2.5"];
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

export function VolcanoVideoWorkspace() {
  const [capabilities, setCapabilities] = useState<VolcanoVideoCapabilities | null>(null);
  const [tasks, setTasks] = useState<VolcanoVideoTask[]>([]);
  const [model, setModel] = useState<VolcanoVideoModelId>("doubao-seedance-2.0");
  const [prompt, setPrompt] = useState("");
  const [ratio, setRatio] = useState("9:16");
  const [resolution, setResolution] = useState("720p");
  const [duration, setDuration] = useState(5);
  const [generateAudio, setGenerateAudio] = useState(true);
  const [referenceImages, setReferenceImages] = useState<VolcanoVideoImageUpload[]>([]);
  const [readingImage, setReadingImage] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState("");
  const [error, setError] = useState("");
  const [hasLoadedTasks, setHasLoadedTasks] = useState(false);
  const firstFrameInputRef = useRef<HTMLInputElement | null>(null);

  const activeTasks = useMemo(() => tasks.some((task) => task.status === "queued" || task.status === "running"), [tasks]);
  const modelInfo = capabilities?.models.find((item) => item.id === model);
  const durationOptions = Array.from({ length: model === "doubao-seedance-2.5" ? 27 : 12 }, (_, index) => index + 4);

  async function refreshTasks() {
    const next = await loadVolcanoVideoTasks();
    setTasks(next);
    setHasLoadedTasks(true);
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

  useEffect(() => {
    if (!activeTasks) return;
    const timer = window.setInterval(() => {
      void loadVolcanoVideoTasks().then(setTasks).catch(() => undefined);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [activeTasks]);

  useEffect(() => {
    const maxDuration = model === "doubao-seedance-2.5" ? 30 : 15;
    if (duration > maxDuration) setDuration(maxDuration);
  }, [model, duration]);


  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!capabilities?.configured || submitting) return;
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
      };
      const task = await createVolcanoVideoTask(input);
      setTasks((current) => [task, ...current.filter((item) => item.id !== task.id)]);
      setPrompt("");
      setReferenceImages([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法创建视频任务。");
    } finally {
      setSubmitting(false);
    }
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
      <div><p className="eyebrow">Seedance 2.0 / 2.5</p><h1>火山官方视频</h1><p>输入提示词，创建异步视频任务。</p></div>
      <button className="icon-button" type="button" title="刷新任务" aria-label="刷新任务" onClick={() => void refreshTasks().catch((cause) => setError(cause instanceof Error ? cause.message : "刷新失败。"))}>
        <RefreshCw size={17} />
      </button>
    </header>

    {error && <div className="volcano-video-alert" role="alert"><AlertTriangle size={17} />{error}</div>}
    {!loading && capabilities && !capabilities.configured && <div className="volcano-video-setup" role="status">
      <AlertTriangle size={18} /><span>官方视频服务尚未配置，管理员完成服务端密钥配置后即可生成。</span>
    </div>}

    <form className="panel volcano-video-form" onSubmit={submit}>
      <div className="volcano-video-settings">
        <label className="field"><span>模型</span><select value={model} onChange={(event) => setModel(event.target.value as VolcanoVideoModelId)}>
          {(capabilities?.models || MODEL_IDS.map((id) => ({ id, label: id.endsWith("2.5") ? "Seedance 2.5" : "Seedance 2.0", minDuration: 4, maxDuration: id.endsWith("2.5") ? 30 : 15 }))).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <label className="field"><span>比例</span><select value={ratio} onChange={(event) => setRatio(event.target.value)}>
          {(capabilities?.ratios || Object.keys(RATIO_LABELS)).map((value) => <option key={value} value={value}>{RATIO_LABELS[value] || value}</option>)}
        </select></label>
        <label className="field"><span>时长</span><select value={duration} onChange={(event) => setDuration(Number(event.target.value))}>
          <option value={-1}>智能选择</option>{durationOptions.map((seconds) => <option key={seconds} value={seconds}>{seconds} 秒</option>)}
        </select></label>
        <label className="field"><span>分辨率</span><select value={resolution} onChange={(event) => setResolution(event.target.value)}>
          {(capabilities?.resolutions || ["480p", "720p", "1080p"]).map((value) => <option key={value} value={value}>{value}</option>)}
        </select></label>
        <label className="volcano-audio-toggle"><input type="checkbox" checked={generateAudio} onChange={(event) => setGenerateAudio(event.target.checked)} /><span><strong>生成音频</strong><small>同步生成对白、音效和配乐</small></span></label>
      </div>
      <label className="field volcano-prompt-field"><span>提示词</span><textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={2000} rows={5} placeholder="描述主体、镜头运动、节奏与氛围" required /></label>
      <section className="volcano-video-image-field" aria-label="参考图片">
        <div className="volcano-video-image-heading"><div><strong>参考图片（可选，最多 5 张）</strong><span>可在提示词中用“图片1、图片2”说明每张图的用途。</span></div>
          <input ref={firstFrameInputRef} type="file" accept="image/*" multiple hidden onChange={(event) => {
            const files = Array.from(event.target.files || []);
            event.currentTarget.value = "";
            if (!files.length) return;
            if (referenceImages.length + files.length > 5) { setError("参考图片最多上传 5 张。"); return; }
            if (referenceImages.reduce((sum, image) => sum + image.size, 0) + files.reduce((sum, file) => sum + file.size, 0) > 40 * 1024 * 1024) { setError("参考图片合计不能超过 40MB。"); return; }
            setReadingImage(true); setError("");
            void Promise.all(files.map(readFirstFrameImage)).then(images => setReferenceImages(current => [...current, ...images])).catch(cause => setError(cause instanceof Error ? cause.message : "参考图片读取失败。")).finally(() => setReadingImage(false));
          }} />
          <button className="secondary" type="button" disabled={readingImage || submitting || referenceImages.length >= 5} onClick={() => firstFrameInputRef.current?.click()}><ImagePlus size={16} />添加图片（{referenceImages.length}/5）</button>
        </div>
        {referenceImages.map((image, index) => <div className="volcano-video-image-preview" key={index}>
          <img src={image.dataUrl} alt={`参考图片 ${index + 1}`} />
          <div><strong>图片{index + 1}：{image.fileName}</strong><span>{formatImageSize(image.size)}</span></div>
          <button className="ghost" type="button" disabled={submitting || readingImage} onClick={() => setReferenceImages(current => current.filter((_, i) => i !== index))} aria-label={`移除图片${index + 1}`}><X size={16} />移除</button>
        </div>)}
        <p className="volcano-video-image-help">单张小于 30MB，合计不超过 40MB。</p>
      </section>
      <footer className="volcano-video-form-footer"><span>{modelInfo ? `${modelInfo.minDuration}–${modelInfo.maxDuration} 秒` : "Seedance 视频生成"} · {prompt.length}/2000</span>
        <button className="primary" type="submit" disabled={submitting || readingImage || !capabilities?.configured || !prompt.trim()}>
          {submitting ? <Loader2 className="spin" size={17} /> : <Play size={16} fill="currentColor" />}{submitting ? "提交中" : "开始生成"}
        </button>
      </footer>
    </form>

    <section className="volcano-video-history" aria-label="官方视频任务">
      <header><div><h2>任务记录</h2><span>{tasks.length} 个任务{activeTasks ? " · 正在处理" : ""} · 视频保留 30 天</span></div></header>
      {loading ? <div className="volcano-video-empty"><Loader2 className="spin" size={20} />正在载入任务</div> : !hasLoadedTasks || tasks.length === 0 ? <div className="volcano-video-empty"><Video size={25} /><strong>还没有官方视频任务</strong></div> : <div className="volcano-video-task-list">
        {tasks.map((task) => <article className="panel volcano-video-task" key={task.id}>
          <div className="volcano-video-task-info">
            <div className="volcano-video-task-meta"><span className={`status-pill status-${task.status === "done" ? "done" : task.status === "error" ? "error" : task.status === "cancelled" ? "cancelled" : "running"}`}>{statusLabel(task.status)}</span><strong>{task.input.model === "doubao-seedance-2.5" ? "Seedance 2.5" : "Seedance 2.0"}</strong><time>{formatDate(task.createdAt)}</time></div>
            <p className="volcano-video-task-prompt">{task.input.prompt}</p>
            {!!task.input.referenceImages?.length && <p className="volcano-video-task-image"><ImagePlus size={14} />参考图片：{task.input.referenceImages.map(image => image.fileName || "已上传").join("、")}</p>}
            {task.input.firstFrameImage && <p className="volcano-video-task-image"><ImagePlus size={14} />首帧图片：{task.input.firstFrameImage.fileName || "已上传"}</p>}
            <span className="volcano-video-task-settings">{RATIO_LABELS[task.input.ratio] || task.input.ratio} · {task.input.duration === -1 ? "智能时长" : `${task.input.duration} 秒`} · {task.input.resolution} · {task.input.generateAudio ? "有声" : "无声"}</span>
            {task.error && <p className="volcano-video-task-error">{task.error}</p>}
            {task.warning && <p className="volcano-video-task-warning">{task.warning}</p>}
            {task.providerUsage?.total_tokens && <small className="volcano-video-usage">本次用量 {task.providerUsage.total_tokens.toLocaleString()} tokens</small>}
            <div className="volcano-video-task-actions">
              {(task.status === "queued" || task.status === "running") && <button className="secondary" type="button" disabled={busyTaskId === task.id} onClick={() => void cancel(task)}><X size={15} />取消</button>}
              {task.status === "error" && !task.submissionUncertain && (task.resumeAvailable || task.retryable !== false) && <button className="secondary" type="button" disabled={busyTaskId === task.id || activeTasks} onClick={() => void retry(task)}><RefreshCw size={15} />{task.resumeAvailable ? "恢复结果" : "重试"}</button>}
              {task.results[0]?.url && <a className="secondary" href={`${task.results[0].url}${task.results[0].url.includes("?") ? "&" : "?"}v=${encodeURIComponent(task.updatedAt || task.createdAt)}`} download><Download size={15} />下载视频</a>}
            </div>
          </div>
          {task.results[0]?.url ? <video className="volcano-video-player" src={`${task.results[0].url}${task.results[0].url.includes("?") ? "&" : "?"}v=${encodeURIComponent(task.updatedAt || task.createdAt)}`} controls preload="metadata" playsInline /> : <div className="volcano-video-output"><Video size={25} /><span>{task.status === "queued" ? "等待执行" : task.status === "running" ? "生成完成后显示预览" : "暂无视频结果"}</span></div>}
        </article>)}
      </div>}
    </section>
  </section>;
}
