import { useEffect, useRef, useState } from "react";
import { ArrowUp, Loader2, Play, RefreshCw, Users, X } from "lucide-react";
import { loadTeamVideos, teamVideoUrl, type TeamVideo } from "./lib/volcanoVideoApi";

const pageSize = 12;
const postedAt = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export function jumpToVideos(target: "my-videos" | "team-videos") {
  const section = document.getElementById(target);
  section?.focus({ preventScroll: true });
  section?.scrollIntoView({ block: "start" });
}

function VideoPreview({ video, close }: { video: TeamVideo; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="team-video-dialog" aria-labelledby="team-player-title"
    onClose={close} onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
    <header>
      <strong id="team-player-title">{video.username} 的成片</strong>
      <button type="button" className="icon-button" aria-label="关闭预览" onClick={() => dialog.current?.close()}><X size={18}/></button>
    </header>
    <video src={teamVideoUrl(video.id, "media")} controls autoPlay playsInline onError={() => setFailed(true)} />
    {failed && <p role="alert">播放失败，请关闭预览并刷新团队成片。</p>}
  </dialog>;
}

export function VolcanoTeamGallery({ account }: { account: string }) {
  const [items, setItems] = useState<TeamVideo[]>([]);
  const [owner, setOwner] = useState("");
  const [limit, setLimit] = useState(pageSize);
  const [playing, setPlaying] = useState<TeamVideo | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError("");
    void loadTeamVideos(account, signal).then(videos => {
      if (signal.aborted) return;
      setItems(videos);
      setOwner(previous => videos.some(video => video.username === previous) ? previous : "");
    }).catch(cause => {
      if (signal.aborted) return;
      setItems([]);
      setError(cause instanceof Error ? cause.message : "暂时无法加载团队成片。");
    }).finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [account, revision]);

  const owners = Array.from(new Set(items.map(video => video.username))).sort();
  const filtered = owner ? items.filter(video => video.username === owner) : items;
  return <section id="team-videos" className="volcano-video-history team-videos" tabIndex={-1} aria-label="团队成片">
    <header>
      <div><Users size={19}/><h2>团队成片</h2>
        <span>仅展示其他账号的成片{!loading && !error && ` · 共 ${filtered.length} 条`}</span>
      </div>
      <div className="volcano-history-controls">
        <select aria-label="筛选生成账号" value={owner} disabled={loading || !owners.length}
          onChange={event => { setOwner(event.target.value); setLimit(pageSize); }}>
          <option value="">全部其他账号</option>
          {owners.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
        <button className="icon-button" type="button" aria-label="刷新团队成片" title="刷新团队成片"
          disabled={loading} onClick={() => setRevision(value => value + 1)}><RefreshCw size={16}/></button>
        <button type="button" className="secondary video-section-link" onClick={() => jumpToVideos("my-videos")}><ArrowUp size={15}/>我的任务</button>
      </div>
    </header>
    {loading ? <div className="volcano-video-empty" role="status"><Loader2 className="spin" size={20}/>正在载入成片</div>
      : error ? <div className="volcano-video-alert" role="alert">{error}</div>
      : !filtered.length ? <div className="volcano-video-empty">其他账号暂时没有可播放的成片</div>
      : <div className="team-video-grid">
        {filtered.slice(0, limit).map(video => {
          const date = postedAt.format(new Date(video.createdAt));
          return <figure key={video.id}>
            <button type="button" aria-label={`播放 ${video.username} 的成片 ${date}`} onClick={() => setPlaying(video)}>
              <img loading="lazy" src={teamVideoUrl(video.id, "poster")} alt="" onError={event => { event.currentTarget.hidden = true; }}/>
              <span><Play size={17} fill="currentColor"/></span>
            </button>
            <figcaption>
              <strong>{video.username}</strong>
              <time dateTime={video.createdAt}>{date}</time>
            </figcaption>
          </figure>;
        })}
      </div>}
    {!loading && filtered.length > limit && <button type="button" className="secondary team-video-more"
      onClick={() => setLimit(value => value + pageSize)}>加载更多成片</button>}
    {playing && <VideoPreview video={playing} close={() => setPlaying(null)}/>}
  </section>;
}
