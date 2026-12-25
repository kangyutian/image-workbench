import { useEffect, useRef, useState } from "react";
import { ImagePlus, RefreshCw, Trash2 } from "lucide-react";
import { deleteAsset, listAssets, updateAsset, uploadAsset, type LibraryAsset } from "./lib/assetApi";

export function AssetLibraryWorkspace() {
  const [assets, setAssets] = useState<LibraryAsset[]>([]);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  async function refresh() {
    try { setAssets(await listAssets()); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "无法载入素材。"); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, []);

  async function upload(files: File[]) {
    setBusy(true); setError("");
    try { for (const file of files) await uploadAsset(file); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "素材上传失败。"); }
    finally { setBusy(false); try { setAssets(await listAssets()); } catch { /* Keep the upload error visible. */ } }
  }

  async function toggle(asset: LibraryAsset) {
    setBusy(true); setError("");
    try { const updated = await updateAsset(asset.id, { shared: !asset.shared }); setAssets(current => current.map(item => item.id === asset.id ? updated : item)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "共享设置失败。"); }
    finally { setBusy(false); }
  }

  async function remove(asset: LibraryAsset) {
    if (!window.confirm(`删除素材“${asset.name}”？使用它的模板可能需要重新选择素材。`)) return;
    setBusy(true); setError("");
    try { await deleteAsset(asset.id); setAssets(current => current.filter(item => item.id !== asset.id)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "素材删除失败。"); }
    finally { setBusy(false); }
  }

  const visible = assets.filter(asset => asset.name.toLowerCase().includes(filter.toLowerCase()));
  return <section className="asset-library-workspace">
    <header className="volcano-video-heading"><div><p className="eyebrow">ASSET LIBRARY</p><h1>素材库</h1><p>保存图片和视频；素材默认只有自己可见。</p></div><button className="secondary" type="button" onClick={() => void refresh()}><RefreshCw size={16} />刷新</button></header>
    <div className="panel asset-library-toolbar"><label className="field"><span>搜索素材</span><input value={filter} onChange={event => setFilter(event.target.value)} placeholder="输入素材名称" /></label><input ref={inputRef} type="file" hidden multiple accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime" onChange={event => { const files = Array.from(event.target.files || []); event.currentTarget.value = ""; if (files.length) void upload(files); }} /><button className="primary" type="button" disabled={busy} onClick={() => inputRef.current?.click()}><ImagePlus size={16} />{busy ? "处理中…" : "上传素材"}</button></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {loading ? <p>正在加载素材…</p> : visible.length === 0 ? <div className="panel asset-library-empty">{filter ? "没有找到匹配的素材。" : "还没有素材，上传图片或视频开始使用。"}</div> : <div className="asset-library-grid">{visible.map(asset => <article className="panel asset-library-card" key={asset.id}>
      {asset.kind === "image" ? <img loading="lazy" src={asset.url} alt={asset.name} /> : <video src={asset.url} controls preload="none" />}
      <strong title={asset.name}>{asset.name}</strong><small>{asset.kind === "image" ? "图片" : "视频"} · {(asset.size / 1024 / 1024).toFixed(1)} MB · {asset.shared ? "团队共享" : "个人"} · {asset.owner}</small>
      {asset.canEdit && <div className="asset-library-actions"><button className="secondary" type="button" disabled={busy} onClick={() => void toggle(asset)}>{asset.shared ? "取消共享" : "共享给团队"}</button><button className="ghost" type="button" disabled={busy} onClick={() => void remove(asset)} aria-label={`删除${asset.name}`}><Trash2 size={15} />删除</button></div>}
    </article>)}</div>}
  </section>;
}
