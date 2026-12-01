import { PointerEvent, useEffect, useRef, useState } from "react";
import { listVideoReferences, type LibraryAsset } from "./lib/assetApi";
import { loadVolcanoVideoTasks, type VolcanoVideoTask } from "./lib/volcanoVideoApi";

type CanvasNode = { id: string; type: "asset" | "task" | "result"; refId: string; x: number; y: number };
type CanvasGraph = { nodes: CanvasNode[]; edges: Array<{ from: string; to: string }> };
type TimelineClip = { taskId: string; startSeconds: number; endSeconds: number };
type Canvas = { id: string; name: string; graph: CanvasGraph; clips: TimelineClip[]; aspectRatio: "9:16" | "16:9" | "1:1"; updatedAt: string };
type CanvasExport = { id: string; status: "queued" | "running" | "done" | "error"; url?: string; error?: string };

async function api(path: string, init?: RequestInit) {
  const response = await fetch(path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || "画布请求失败。");
  return body;
}

export function VideoCanvasWorkspace({ onUseAssets }: { onUseAssets: (assets: LibraryAsset[], task: VolcanoVideoTask) => Promise<void> }) {
  const [canvases, setCanvases] = useState<Canvas[]>([]);
  const [active, setActive] = useState<Canvas | null>(null);
  const [assets, setAssets] = useState<LibraryAsset[]>([]);
  const [tasks, setTasks] = useState<VolcanoVideoTask[]>([]);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connecting, setConnecting] = useState("");
  const [clipChoice, setClipChoice] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportUrl, setExportUrl] = useState("");
  const drag = useRef<{ id: string; x: number; y: number; originX: number; originY: number } | null>(null);

  async function refresh() {
    const [canvasResult, assetResult, taskResult] = await Promise.all([
      api("/workbench/volcano-video/canvases"), listVideoReferences().catch(() => [] as LibraryAsset[]), loadVolcanoVideoTasks(),
    ]);
    setCanvases(canvasResult.canvases); setAssets(assetResult); setTasks(taskResult);
  }
  useEffect(() => { void refresh().catch(cause => setError(cause instanceof Error ? cause.message : "加载画布失败。")); }, []);

  async function create() {
    if (dirty && !window.confirm("当前画布有未保存的修改，继续新建？")) return;
    const name = window.prompt("画布名称", "新建视频画布"); if (!name?.trim()) return;
    setBusy(true); setError("");
    try { const canvas = (await api("/workbench/volcano-video/canvases", { method: "POST", body: JSON.stringify({ name }) })).canvas as Canvas; setCanvases(current => [...current, canvas]); setActive(canvas); setDirty(false); setExportUrl(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "创建画布失败。"); } finally { setBusy(false); }
  }
  async function save() {
    if (!active) return;
    setBusy(true); setError("");
    try { const canvas = (await api(`/workbench/volcano-video/canvases/${active.id}`, { method: "PATCH", body: JSON.stringify({ graph: active.graph, clips: active.clips || [], aspectRatio: active.aspectRatio || "9:16" }) })).canvas as Canvas; setActive(canvas); setCanvases(current => current.map(item => item.id === canvas.id ? canvas : item)); setDirty(false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "保存画布失败。"); } finally { setBusy(false); }
  }
  function switchCanvas(id: string) {
    if (dirty && !window.confirm("当前画布有未保存的修改，继续切换？")) return;
    setActive(canvases.find(item => item.id === id) || null); setDirty(false); setConnecting(""); setExportUrl(""); setClipChoice("");
  }
  function changeGraph(change: (graph: CanvasGraph) => CanvasGraph) { setActive(current => current ? { ...current, graph: change(current.graph) } : null); setDirty(true); }
  function changeClips(clips: TimelineClip[]) { setActive(current => current ? { ...current, clips } : null); setDirty(true); setExportUrl(""); }
  function addTimelineClip(taskId = clipChoice) {
    const task = tasks.find(item => item.id === taskId);
    if (!task || task.status !== "done" || !active) return;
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
  function setAspectRatio(aspectRatio: Canvas["aspectRatio"]) {
    setActive(current => current ? { ...current, aspectRatio } : null); setDirty(true); setExportUrl("");
  }
  async function exportTimeline() {
    if (!active || dirty || !active.clips?.length || exporting) return;
    setExporting(true); setError(""); setExportUrl("");
    try {
      const started = (await api(`/workbench/volcano-video/canvases/${active.id}/exports`, { method: "POST" })).export as CanvasExport;
      let job = started;
      for (let attempt = 0; attempt < 600 && ["queued", "running"].includes(job.status); attempt += 1) {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
        job = (await api(`/workbench/volcano-video/canvases/${active.id}/exports/${started.id}`)).export as CanvasExport;
      }
      if (job.status !== "done" || !job.url) throw new Error(job.error || "视频合成超时，请稍后重试。");
      setExportUrl(`${job.url}?v=${encodeURIComponent(job.id)}`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "视频合成失败。"); }
    finally { setExporting(false); }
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
    <div className="video-canvas-toolbar"><strong>视频创作画布</strong><select aria-label="选择画布" value={active?.id || ""} onChange={event => switchCanvas(event.target.value)}><option value="">选择画布</option>{canvases.map(canvas => <option key={canvas.id} value={canvas.id}>{canvas.name}</option>)}</select><button type="button" className="secondary" disabled={busy} onClick={() => void create()}>新建画布</button><button type="button" className="primary" disabled={!active || !dirty || busy} onClick={() => void save()}>{busy ? "保存中…" : dirty ? "保存画布 · 有修改" : "已保存"}</button></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {active && <>
      <section className="video-canvas-timeline" aria-label="成片时间线">
        <div className="video-canvas-toolbar"><div><strong>成片时间线</strong><span>排序片段、设置入点和出点，合成后可预览并下载。</span></div><label>画面比例 <select value={active.aspectRatio || "9:16"} onChange={event => setAspectRatio(event.target.value as Canvas["aspectRatio"])}><option value="9:16">9:16 竖屏</option><option value="16:9">16:9 横屏</option><option value="1:1">1:1 方形</option></select></label></div>
        <div className="video-canvas-toolbar"><label>添加已完成片段 <select value={clipChoice} onChange={event => setClipChoice(event.target.value)}><option value="">选择视频任务</option>{tasks.filter(task => task.status === "done" && !(active.clips || []).some(clip => clip.taskId === task.id)).map(task => <option key={task.id} value={task.id}>{task.input.prompt.slice(0, 52) || task.id}</option>)}</select></label><button type="button" className="secondary" disabled={!clipChoice || busy} onClick={() => addTimelineClip()}>加入时间线</button><span>{(active.clips || []).length}/20 个片段 · 最长 5 分钟</span></div>
        {(active.clips || []).length === 0 ? <div className="video-canvas-timeline-empty">选择已完成的视频片段，按顺序加入时间线。</div> : <div className="video-canvas-clip-list">
          {(active.clips || []).map((clip, index) => {
            const task = tasks.find(item => item.id === clip.taskId);
            const maxTime = task?.input.duration && task.input.duration > 0 ? task.input.duration : 180;
            return <article className="video-canvas-clip" key={clip.taskId}>
              {task?.results[0]?.url ? <video className="video-canvas-clip-preview" src={task.results[0].url} controls preload="metadata" playsInline /> : <div className="video-canvas-clip-preview video-canvas-clip-missing">视频不可用</div>}
              <div className="video-canvas-clip-details"><strong>片段 {String(index + 1).padStart(2, "0")}</strong><span>{task?.input.prompt?.slice(0, 100) || "任务不可访问"}</span><div className="video-canvas-clip-trim"><label>入点（秒）<input type="number" min="0" max={maxTime} step="0.1" value={clip.startSeconds} onChange={event => updateTimelineClip(index, "startSeconds", Number(event.target.value))} /></label><label>出点（秒）<input type="number" min="0.1" max={maxTime} step="0.1" value={clip.endSeconds} onChange={event => updateTimelineClip(index, "endSeconds", Number(event.target.value))} /></label><span>片段时长 {Math.max(0, clip.endSeconds - clip.startSeconds).toFixed(1)} 秒</span></div></div>
              <div className="video-canvas-clip-actions"><button type="button" disabled={index === 0 || busy} onClick={() => moveTimelineClip(index, -1)}>上移</button><button type="button" disabled={index === (active.clips || []).length - 1 || busy} onClick={() => moveTimelineClip(index, 1)}>下移</button><button type="button" disabled={busy} onClick={() => changeClips((active.clips || []).filter((_, at) => at !== index))}>移除</button></div>
            </article>;
          })}
        </div>}
        <div className="video-canvas-export-bar"><span>合计 {((active.clips || []).reduce((total, clip) => total + clip.endSeconds - clip.startSeconds, 0)).toFixed(1)} 秒{dirty ? " · 请先保存修改" : ""}</span><button type="button" className="primary" disabled={!active.clips?.length || dirty || exporting || busy} onClick={() => void exportTimeline()}>{exporting ? "正在合成…" : "合成并导出 MP4"}</button></div>
        {exportUrl && <div className="video-canvas-export-result"><video src={exportUrl} controls playsInline preload="metadata" /><a className="secondary" href={exportUrl} download="video-canvas.mp4">下载成片</a></div>}
      </section>
      <div className="video-canvas-toolbar"><label>添加素材 <select defaultValue="" onChange={event => { addNode("asset", event.target.value); event.target.value = ""; }}><option value="">选择素材</option>{assets.map(asset => <option key={asset.id} value={asset.id}>{asset.name}</option>)}</select></label><label>添加任务 <select defaultValue="" onChange={event => { addNode("task", event.target.value); event.target.value = ""; }}><option value="">选择视频任务</option>{tasks.map(task => <option key={task.id} value={task.id}>{task.input.prompt.slice(0, 35) || task.id}</option>)}</select></label><span>拖动节点调整位置；点击两个节点的“连线”建立关系。</span></div>
      <div className="video-canvas-scroller"><div className="video-canvas-board" onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <svg className="video-canvas-edges" width="1200" height="900" aria-hidden="true">{active.graph.edges.map(edge => { const from = active.graph.nodes.find(node => node.id === edge.from), to = active.graph.nodes.find(node => node.id === edge.to); return from && to ? <line key={`${edge.from}-${edge.to}`} x1={from.x + 90} y1={from.y + 40} x2={to.x + 90} y2={to.y + 40} stroke="#12a398" strokeWidth="2" /> : null; })}</svg>
        {active.graph.nodes.map(node => { const asset = assets.find(item => item.id === node.refId); const task = tasks.find(item => item.id === node.refId); return <article className="video-canvas-node" key={node.id} style={{ left: node.x, top: node.y }}><div className="video-canvas-node-handle" onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); drag.current = { id: node.id, x: node.x, y: node.y, originX: event.clientX, originY: event.clientY }; }}>☰ {node.type === "asset" ? "素材" : node.type === "result" ? "结果" : "任务"}</div><strong>{node.type === "asset" ? asset?.name || "素材不可访问" : task?.input.prompt?.slice(0, 48) || "任务不可访问"}</strong><div><button type="button" onClick={() => connect(node.id)}>{connecting === node.id ? "选择目标…" : "连线"}</button>{node.type === "task" && <button type="button" onClick={() => void useConnected(node)}>使用连入素材</button>}<button type="button" onClick={() => removeNode(node.id)}>移除</button></div></article>; })}
      </div></div></>}
  </section>;
}
