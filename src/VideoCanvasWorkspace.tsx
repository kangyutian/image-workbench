import { PointerEvent, useEffect, useRef, useState } from "react";
import { useVideoDownloads } from "./VolcanoVideoDownload";
import { listVideoReferences, type LibraryAsset } from "./lib/assetApi";
import { loadVolcanoVideoTasks, type VolcanoVideoTask } from "./lib/volcanoVideoApi";
import {
  createCanvas, loadCanvases, loadCanvasExports, saveCanvas, startCanvasExport,
  type Canvas, type CanvasExport, type CanvasGraph, type CanvasNode, type TimelineClip,
} from "./lib/videoCanvasApi";

const canvasStyles = `
.video-canvas-workspace,
.video-canvas-workspace .video-canvas-timeline,
.video-canvas-workspace .video-canvas-clip-list {
  grid-template-columns: minmax(0, 1fr);
  min-width: 0;
}

.video-canvas-workspace .video-canvas-toolbar select { max-width: min(100%, 240px); }
.video-canvas-workspace .video-canvas-toolbar > div { display: grid; gap: 4px; }
.video-canvas-workspace .video-canvas-toolbar label { display: grid; min-width: 0; }
.video-canvas-workspace .video-canvas-export-bar { flex-wrap: wrap; }
.video-canvas-workspace .video-canvas-downloads { display: grid; gap: 8px; }

@media (max-width: 760px) {
  .video-canvas-workspace.panel,
  .video-canvas-workspace .video-canvas-timeline { padding: 10px; }
  .video-canvas-workspace .video-canvas-toolbar label,
  .video-canvas-workspace .video-canvas-toolbar select { width: 100%; max-width: 100%; }
  .video-canvas-workspace .video-canvas-clip { grid-template-columns: 80px minmax(0, 1fr); }
  .video-canvas-workspace .video-canvas-clip-preview { width: 80px; }
  .video-canvas-workspace .video-canvas-clip-actions { display: flex; grid-column: 1 / -1; justify-content: flex-end; }
  .video-canvas-workspace .video-canvas-clip-actions button,
  .video-canvas-workspace .video-canvas-toolbar select,
  .video-canvas-workspace .video-canvas-clip-trim input { min-height: 40px; }
  .video-canvas-workspace .video-canvas-export-result { grid-template-columns: minmax(0, 1fr); }
  .video-canvas-workspace .video-canvas-node-handle { padding-block: 8px; }
  .video-canvas-workspace .video-canvas-node button { min-height: 32px; }
}
`;

function selectionKey(canvas: Canvas) {
  return `video-canvas:selection:${canvas.accountId || ""}`;
}

function draftKey(canvas: Canvas) {
  return `video-canvas:draft:${canvas.accountId || ""}:${canvas.id}`;
}

function serializeDraft({ graph, clips = [], aspectRatio = "9:16", updatedAt }: Canvas) {
  return JSON.stringify({ graph, clips, aspectRatio, updatedAt });
}

// Only restore drafts for canvases in the authenticated list. Media and task details
// stay out of session storage.
function readDraft(canvas: Canvas): Canvas | null {
  const raw = sessionStorage.getItem(draftKey(canvas));
  if (!raw) return null;
  const { updatedAt, graph, clips, aspectRatio } = JSON.parse(raw);
  if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges) || !Array.isArray(clips) ||
      !["9:16", "16:9", "1:1"].includes(aspectRatio)) throw new Error("无效的画布草稿。");
  return { ...canvas, updatedAt, graph, clips, aspectRatio };
}

function CanvasExports({ canvasId, disabled, summary, downloadButton, visible }: {
  canvasId: string; disabled: boolean; summary: string; downloadButton: ReturnType<typeof useVideoDownloads>; visible: boolean;
}) {
  const [history, setHistory] = useState<CanvasExport[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const pending = history?.some(job => job.status === "running" || job.status === "queued");
  const completed = (history ?? []).filter(job => job.status === "done" && job.url).slice(0, 5);
  const exportDisabled = disabled || !history || loading || starting || pending;

  useEffect(() => {
    let cancelled = false;
    let timer: number;
    let attempts = 0;
    let failures = 0;
    async function refresh() {
      setLoading(true);
      try {
        const jobs = await loadCanvasExports(canvasId);
        if (cancelled) return;
        failures = 0;
        setHistory(jobs);
        setError("");
        if (jobs.some(job => job.status === "running" || job.status === "queued")) {
          if (++attempts >= 600) setError("合成时间较长，请稍后刷新导出记录。");
          else timer = window.setTimeout(refresh, 2000);
        }
      } catch (cause) {
        if (cancelled) return;
        const message = cause instanceof Error ? cause.message : "无法读取导出记录。";
        if (++failures <= 3) {
          setError(`${message} 将自动重新查询导出记录。`);
          timer = window.setTimeout(refresh, 2000 * 2 ** (failures - 1));
        } else {
          setError(`${message} 自动查询已暂停，请手动刷新导出记录。`);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void refresh();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [canvasId, reload]);

  function refreshHistory() {
    setLoading(true);
    setReload(value => value + 1);
  }

  async function exportTimeline() {
    if (exportDisabled) return;
    setStarting(true);
    setError("");
    try {
      const job = await startCanvasExport(canvasId);
      setHistory(items => [job, ...(items ?? [])]);
      if (job.status === "queued" || job.status === "running") refreshHistory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "视频合成失败。");
    } finally {
      setStarting(false);
    }
  }

  return <>
    <div className="video-canvas-export-bar">
      <span>{summary}</span>
      <button type="button" className="primary" disabled={exportDisabled} onClick={() => void exportTimeline()}>
        {starting || pending ? "正在合成…" : "合成并导出 MP4"}
      </button>
    </div>
    {error && <div className="video-canvas-toolbar" role="alert">
      <span>{error}</span><button type="button" className="secondary" disabled={loading || starting} onClick={refreshHistory}>刷新导出记录</button>
    </div>}
    {!error && history?.[0]?.status === "error" && <p className="inline-error" role="alert">{history[0].error || "最近一次视频合成失败。"}</p>}
    {completed.length > 0 && <section className="video-canvas-export-result" aria-label="最近导出">
      {visible && <video src={completed[0].url} controls controlsList="nodownload" playsInline preload="none" />}
      <div className="video-canvas-downloads">
        <strong>最近导出</strong>
        {completed.map(job => job.url && downloadButton(job.id, job.url, {
          label: "下载成片 · " + new Date(job.createdAt).toLocaleString("zh-CN"), canvasId,
        }))}
      </div>
    </section>}
  </>;
}

export function VideoCanvasWorkspace({ accountId, onUseAssets, visible = true }: { accountId:string; visible?: boolean; onUseAssets: (assets: LibraryAsset[], task: VolcanoVideoTask) => Promise<void> }) {
  const [canvases, setCanvases] = useState<Canvas[]>([]);
  const downloadButton = useVideoDownloads(accountId);
  const [selectedId, setSelectedId] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Canvas>>({});
  const [assets, setAssets] = useState<LibraryAsset[]>([]);
  const [tasks, setTasks] = useState<VolcanoVideoTask[]>([]);
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const [busy, setBusy] = useState<"loading" | "saving" | "creating" | "">("loading");
  const [connecting, setConnecting] = useState("");
  const [clipChoice, setClipChoice] = useState("");
  const drag = useRef<{ id: string; x: number; y: number; originX: number; originY: number } | null>(null);
  const saved = canvases.find(item => item.id === selectedId);
  const active = drafts[selectedId] || saved;
  const hasExpiredClip = active?.clips?.some(clip => tasks.some(task => task.id === clip.taskId && task.resultExpired));
  const dirty = Boolean(drafts[selectedId]);
  const hasDrafts = Object.keys(drafts).length > 0;
  const conflict = dirty && active?.updatedAt !== saved?.updatedAt;

  useEffect(() => {
    let cancelled = false;
    void loadCanvases().then(items => {
      if (cancelled) return;
      setCanvases(items);
      if (!items.length) return;
      const restored: Record<string, Canvas> = {};
      try {
        const last = sessionStorage.getItem(selectionKey(items[0]));
        if (last && items.some(item => item.id === last)) setSelectedId(last);
        for (const item of items) {
          const draft = readDraft(item);
          if (draft) restored[item.id] = draft;
        }
      } catch {
        setStorageError("部分本地草稿无法恢复，请检查浏览器存储设置。");
      }
      setDrafts(restored);
    }).catch(cause => { if (!cancelled) setError(cause.message); })
      .finally(() => { if (!cancelled) setBusy(""); });
    void listVideoReferences().then(items => { if (!cancelled) setAssets(items); }).catch(() => {
      if (!cancelled) setError("素材列表加载失败，请稍后刷新。");
    });
    void loadVolcanoVideoTasks(accountId).then(items => { if (!cancelled) setTasks(items); }).catch(() => {
      if (!cancelled) setError("视频任务加载失败，请稍后刷新。");
    });
    return () => { cancelled = true; };
  }, [accountId]);

  useEffect(() => {
    if (!hasDrafts) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasDrafts]);

  useEffect(() => {
    if (!active || !dirty) return;
    try {
      sessionStorage.setItem(draftKey(active), serializeDraft(active));
    } catch {
      setStorageError("本地草稿写入失败，请在离开前保存画布。");
    }
  }, [active, dirty]);

  function switchCanvas(next?: Canvas) {
    drag.current = null;
    setSelectedId(next?.id || "");
    setConnecting("");
    setClipChoice("");
    setError("");
    try {
      if (next) sessionStorage.setItem(selectionKey(next), next.id);
      else if (saved) sessionStorage.removeItem(selectionKey(saved));
    } catch {
      setStorageError("无法使用本地存储，请在离开前保存画布。");
    }
  }

  async function create() {
    const name = window.prompt("画布名称", "新建视频画布");
    if (!name?.trim()) return;
    setBusy("creating");
    setError("");
    try {
      const canvas = await createCanvas(name);
      setCanvases(items => [...items, canvas]);
      switchCanvas(canvas);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "创建画布失败。");
    } finally { setBusy(""); }
  }

  function clearDraft(snapshot: Canvas, result?: Canvas) {
    try {
      // The workspace may have remounted and written a newer draft while saving.
      const key = draftKey(snapshot);
      if (sessionStorage.getItem(key) === serializeDraft(snapshot)) sessionStorage.removeItem(key);
    } catch { setStorageError("无法清除本地草稿，请检查浏览器存储设置。"); }
    setDrafts(items => {
      // A PATCH acknowledges the submitted snapshot only. Rebase later edits on its timestamp.
      if (result && items[snapshot.id] !== snapshot) {
        return { ...items, [snapshot.id]: { ...items[snapshot.id], updatedAt: result.updatedAt } };
      }
      const remaining = { ...items };
      delete remaining[snapshot.id];
      return remaining;
    });
  }

  async function save() {
    if (!active || !dirty || busy) return;
    if (conflict && !window.confirm("服务器上的画布已更新，确认用本地修改覆盖？")) return;
    setBusy("saving");
    setError("");
    try {
      const canvas = await saveCanvas(active);
      setCanvases(items => items.map(item => item.id === canvas.id ? canvas : item));
      clearDraft(active, canvas);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存画布失败。");
    } finally { setBusy(""); }
  }

  function edit(change: (current: Canvas) => Canvas) {
    if (!active) return;
    setDrafts(items => ({ ...items, [active.id]: change(items[active.id] || active) }));
  }
  function changeGraph(change: (graph: CanvasGraph) => CanvasGraph) {
    edit(current => ({ ...current, graph: change(current.graph) }));
  }
  function changeClips(clips: TimelineClip[]) {
    edit(current => ({ ...current, clips }));
  }
  function addTimelineClip(taskId = clipChoice) {
    const task = tasks.find(item => item.id === taskId);
    if (!task || task.status !== "done" || task.resultExpired || !active) return;
    if ((active.clips || []).some(clip => clip.taskId === taskId)) { setError("这个视频片段已经在时间线上。"); return; }
    if ((active.clips || []).length >= 20) { setError("一个时间线最多添加 20 个视频片段。"); return; }
    const length = task.input.duration > 0 ? task.input.duration : 5;
    changeClips([...(active.clips || []), { taskId, startSeconds: 0, endSeconds: length }]);
    setClipChoice(""); setError("");
  }
  function updateTimelineClip(index: number, field: "startSeconds" | "endSeconds", value: number) {
    const clips = [...(active?.clips || [])];
    if (!clips[index]) return;
    clips[index] = { ...clips[index], [field]: Number.isFinite(value) ? value : 0 };
    changeClips(clips);
  }
  function moveTimelineClip(index: number, offset: number) {
    const clips = [...(active?.clips || [])];
    const target = index + offset;
    if (target < 0 || target >= clips.length) return;
    [clips[index], clips[target]] = [clips[target], clips[index]];
    changeClips(clips);
  }
  function addNode(type: CanvasNode["type"], refId: string) {
    if (!active || !refId) return;
    if (active.graph.nodes.length >= 100) { setError("一个画布最多添加 100 个节点。"); return; }
    const offset = active.graph.nodes.length % 5;
    changeGraph(graph => ({ ...graph, nodes: [...graph.nodes, { id: crypto.randomUUID(), type, refId, x: 30 + offset * 190, y: 35 + Math.floor(graph.nodes.length / 5) * 145 }] }));
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    const { id, x, y, originX, originY } = drag.current;
    const dx = event.clientX - originX, dy = event.clientY - originY;
    changeGraph(graph => ({ ...graph, nodes: graph.nodes.map(node => node.id === id ? { ...node, x: Math.max(0, Math.min(980, x + dx)), y: Math.max(0, Math.min(730, y + dy)) } : node) }));
  }
  function connect(to: string) {
    if (!connecting) { setConnecting(to); return; }
    if (connecting !== to) changeGraph(graph => graph.edges.some(edge => edge.from === connecting && edge.to === to) ? graph : { ...graph, edges: [...graph.edges, { from: connecting, to }] });
    setConnecting("");
  }
  function removeNode(id: string) { changeGraph(graph => ({ nodes: graph.nodes.filter(node => node.id !== id), edges: graph.edges.filter(edge => edge.from !== id && edge.to !== id) })); }
  async function useConnected(node: CanvasNode) {
    if (!active) return;
    if (dirty) { setError("请先保存画布，再使用连入素材。"); return; }
    const ids = active.graph.edges.filter(edge => edge.to === node.id).map(edge => active.graph.nodes.find(item => item.id === edge.from)).filter((item): item is CanvasNode => !!item && item.type === "asset").map(item => item.refId);
    const selected = ids.map(id => assets.find(asset => asset.id === id)).filter((asset): asset is LibraryAsset => !!asset);
    if (!selected.length || selected.length !== ids.length) { setError("请先连入有权访问的素材节点。"); return; }
    const task = tasks.find(item => item.id === node.refId);
    if (!task) { setError("该任务不可访问，请刷新画布。"); return; }
    try { await onUseAssets(selected, task); } catch (cause) { setError(cause instanceof Error ? cause.message : "无法使用画布素材。"); }
  }

  return <section className="panel video-canvas-workspace">
    <style>{canvasStyles}</style>
    <div className="video-canvas-toolbar">
      <strong>视频创作画布</strong>
      <select aria-label="选择画布" value={selectedId} disabled={Boolean(busy)} onChange={event => switchCanvas(canvases.find(item => item.id === event.target.value))}>
        <option value="">选择画布</option>
        {canvases.map(canvas => <option key={canvas.id} value={canvas.id}>{canvas.name}{drafts[canvas.id] ? " · 未保存" : ""}</option>)}
      </select>
      <button type="button" className="secondary" disabled={Boolean(busy)} onClick={() => void create()}>{busy === "creating" ? "新建中…" : "新建画布"}</button>
      <button type="button" className="primary" disabled={!dirty || Boolean(busy)} onClick={() => void save()}>
        {!active ? "保存画布" : busy === "saving" ? "保存中…" : dirty ? "保存画布 · 有修改" : "已保存"}
      </button>
      {dirty && active && <button type="button" className="secondary" disabled={Boolean(busy)} onClick={() => {
        if (window.confirm("放弃此画布的未保存修改？")) clearDraft(active);
      }}>放弃修改</button>}
    </div>
    {!active && <div className="video-canvas-timeline-empty">{busy === "loading" ? "正在加载画布…" : "请选择或新建画布，编辑时间线并查看最近导出。"}</div>}
    {storageError && <p className="inline-error" role="alert">{storageError}</p>}
    {conflict && <p className="inline-error" role="alert">服务器上的画布已更新。当前显示本地草稿，放弃修改可查看服务器版本。</p>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {active && <>
      <section className="video-canvas-timeline" aria-label="成片时间线">
        <div className="video-canvas-toolbar"><div><strong>成片时间线</strong><span>排序片段、设置入点和出点，合成后可预览并下载。</span></div><label>画面比例 <select value={active.aspectRatio || "9:16"} onChange={event => { const aspectRatio = event.target.value as Canvas["aspectRatio"]; edit(current => ({ ...current, aspectRatio })); }}><option value="9:16">9:16 竖屏</option><option value="16:9">16:9 横屏</option><option value="1:1">1:1 方形</option></select></label></div>
        <div className="video-canvas-toolbar"><label>添加已完成片段 <select value={clipChoice} onChange={event => setClipChoice(event.target.value)}><option value="">选择视频任务</option>{tasks.filter(task => task.status === "done" && !task.resultExpired && !(active.clips || []).some(clip => clip.taskId === task.id)).map(task => <option key={task.id} value={task.id}>{task.input.prompt.slice(0, 52) || task.id}</option>)}</select></label><button type="button" className="secondary" disabled={!clipChoice || Boolean(busy)} onClick={() => addTimelineClip()}>加入时间线</button><span>{(active.clips || []).length}/20 个片段 · 最长 5 分钟</span></div>
        {(active.clips || []).length === 0 ? <div className="video-canvas-timeline-empty">选择已完成的视频片段，按顺序加入时间线。</div> : <div className="video-canvas-clip-list">
          {(active.clips || []).map((clip, index) => {
            const task = tasks.find(item => item.id === clip.taskId);
            const maxTime = task?.input.duration && task.input.duration > 0 ? task.input.duration : 180;
            return <article className="video-canvas-clip" key={clip.taskId}>
              {visible && !task?.resultExpired && task?.results[0]?.url ? <video className="video-canvas-clip-preview" src={task.results[0].url}
                poster={`/workbench/volcano-video/tasks/${encodeURIComponent(task.id)}/poster`}
                controls preload="none" playsInline /> : <div className="video-canvas-clip-preview video-canvas-clip-missing">{task?.resultExpired ? "视频已过期" : "视频不可用"}</div>}
              <div className="video-canvas-clip-details"><strong>片段 {String(index + 1).padStart(2, "0")}</strong><span>{task?.input.prompt?.slice(0, 100) || "任务不可访问"}</span><div className="video-canvas-clip-trim"><label>入点（秒）<input type="number" min="0" max={maxTime} step="0.1" value={clip.startSeconds} onChange={event => updateTimelineClip(index, "startSeconds", Number(event.target.value))} /></label><label>出点（秒）<input type="number" min="0.1" max={maxTime} step="0.1" value={clip.endSeconds} onChange={event => updateTimelineClip(index, "endSeconds", Number(event.target.value))} /></label><span>片段时长 {Math.max(0, clip.endSeconds - clip.startSeconds).toFixed(1)} 秒</span></div></div>
              <div className="video-canvas-clip-actions"><button type="button" disabled={index === 0 || Boolean(busy)} onClick={() => moveTimelineClip(index, -1)}>上移</button><button type="button" disabled={index === (active.clips || []).length - 1 || Boolean(busy)} onClick={() => moveTimelineClip(index, 1)}>下移</button><button type="button" disabled={Boolean(busy)} onClick={() => changeClips((active.clips || []).filter((_, at) => at !== index))}>移除</button></div>
            </article>;
          })}
        </div>}
        <CanvasExports key={active.id} canvasId={active.id} visible={visible} downloadButton={downloadButton} disabled={!active.clips?.length || hasExpiredClip || dirty || Boolean(busy)}
          summary={`合计 ${(active.clips || []).reduce((total, clip) => total + clip.endSeconds - clip.startSeconds, 0).toFixed(1)} 秒${dirty ? " · 请先保存修改" : ""}`} />
      </section>
      <div className="video-canvas-toolbar"><label>添加素材 <select defaultValue="" onChange={event => { addNode("asset", event.target.value); event.target.value = ""; }}><option value="">选择素材</option>{assets.map(asset => <option key={asset.id} value={asset.id}>{asset.name}</option>)}</select></label><label>添加任务 <select defaultValue="" onChange={event => { addNode("task", event.target.value); event.target.value = ""; }}><option value="">选择视频任务</option>{tasks.map(task => <option key={task.id} value={task.id}>{task.input.prompt.slice(0, 35) || task.id}</option>)}</select></label><span>拖动节点调整位置；点击两个节点的“连线”建立关系。</span></div>
      <div className="video-canvas-scroller"><div className="video-canvas-board" onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <svg className="video-canvas-edges" width="1200" height="900" aria-hidden="true">{active.graph.edges.map(edge => { const from = active.graph.nodes.find(node => node.id === edge.from), to = active.graph.nodes.find(node => node.id === edge.to); return from && to ? <line key={`${edge.from}-${edge.to}`} x1={from.x + 90} y1={from.y + 40} x2={to.x + 90} y2={to.y + 40} stroke="#12a398" strokeWidth="2" /> : null; })}</svg>
        {active.graph.nodes.map(node => { const asset = assets.find(item => item.id === node.refId); const task = tasks.find(item => item.id === node.refId); return <article className="video-canvas-node" key={node.id} style={{ left: node.x, top: node.y }}><div className="video-canvas-node-handle" onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { id: node.id, x: node.x, y: node.y, originX: event.clientX, originY: event.clientY }; }}>☰ {node.type === "asset" ? "素材" : node.type === "result" ? "结果" : "任务"}</div><strong>{node.type === "asset" ? asset?.name || "素材不可访问" : task?.input.prompt?.slice(0, 48) || "任务不可访问"}</strong><div><button type="button" onClick={() => connect(node.id)}>{connecting === node.id ? "选择目标…" : "连线"}</button>{node.type === "task" && <button type="button" onClick={() => void useConnected(node)}>使用连入素材</button>}<button type="button" onClick={() => removeNode(node.id)}>移除</button></div></article>; })}
      </div></div></>}
  </section>;
}
