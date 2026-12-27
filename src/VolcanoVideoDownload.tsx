import { useEffect, useRef, useState, type ReactNode } from "react";
import { Download, Link2, Pause, X } from "lucide-react";
import { requestVideoLink } from "./lib/volcanoVideoApi";
import { captureAccountGuard } from "./lib/accountFetch";
import { InvalidVideoDownload, VideoDownload, videoMediaPath } from "./lib/volcanoVideoDownload";

type LinkAction = "download" | "copy";

// The server has checked the signed MP4, but the client can have different DNS or routing.
// Only test connectivity. An opaque HTTP response (even 403 on the bucket root) is fine.
async function canReachCloud(url: string, signal: AbortSignal) {
  const probe = new AbortController();
  const cancel = () => probe.abort();
  const timeout = window.setTimeout(cancel, 2500);
  signal.addEventListener("abort", cancel, {once: true});
  try {
    await fetch(new URL(url).origin + "/", {
      method: "HEAD", mode: "no-cors", credentials: "omit", referrerPolicy: "no-referrer",
      cache: "no-store", signal: probe.signal,
    });
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
  }
}

function PersonalVideoDownloads({id, account, backupActive, renderBackup}: {
  id: string;
  account: string;
  backupActive: boolean;
  renderBackup: (onStart: () => void) => ReactNode;
}) {
  const pending = useRef<AbortController>();
  const [busy, setBusy] = useState<LinkAction>();
  const [notice, setNotice] = useState("");
  const [manual, setManual] = useState("");
  const [expiresAt, setExpiresAt] = useState(0);
  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(() => {
      setManual("");
      setNotice("链接已过期，请重新复制链接。");
      setExpiresAt(0);
    }, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);
  useEffect(() => () => {
    pending.current?.abort();
    pending.current = undefined;
  }, [account,id]);

  function switchToBackup() {
    // A late response or connectivity probe must never open a second download.
    if (busy === "download") {
      pending.current?.abort();
      pending.current = undefined;
      setBusy(undefined);
    }
    if (busy !== "copy" && !expiresAt) setNotice("");
  }

  async function handle(action: LinkAction) {
    if (pending.current || (action === "download" && backupActive)) return;
    const controller = new AbortController();
    pending.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 12_000);
    setBusy(action);
    setExpiresAt(0);
    setManual("");
    setNotice("");
    try {
      const checkAccount = captureAccountGuard();
      const link = await requestVideoLink(id,account,controller.signal);
      controller.signal.throwIfAborted();
      window.clearTimeout(timer);
      const until = new Date(link.expiresAt).toLocaleString("zh-CN", {
        month:"numeric", day:"numeric", hour:"2-digit", minute:"2-digit", hour12:false,
      });
      const source = link.direct ? "移动云" : "工作台";
      if (action === "copy") {
        try {
          await navigator.clipboard.writeText(link.url);
          if (controller.signal.aborted) return;
          setNotice(source + "链接已复制，有效至 " + until + "。持链接者可下载。");
        } catch {
          if (controller.signal.aborted) return;
          setManual(link.url);
          setNotice("请手动复制，有效至 " + until + "。持链接者可下载。");
        }
        setExpiresAt(link.expiresAt);
      } else {
        const direct = link.direct && await canReachCloud(link.url, controller.signal);
        controller.signal.throwIfAborted();
        checkAccount();
        // Both servers send an attachment. A new window can be blocked when a slow
        // link request outlasts the original click's user activation.
        const a = document.createElement("a");
        a.href = link.direct && !direct ? videoMediaPath(id) + "?download=1" : link.url;
        a.rel = "noopener noreferrer";
        a.referrerPolicy = "no-referrer";
        if (!direct) a.download = "seedance-" + id + ".mp4";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setNotice((direct ? "已请求移动云下载" : "已转用工作台存档") + "。未开始可用备用下载。");
      }
    } catch {
      if (pending.current === controller) setNotice("暂时无法获取链接，请使用备用下载。");
    } finally {
      window.clearTimeout(timer);
      if (pending.current === controller) {
        pending.current = undefined;
        setBusy(undefined);
      }
    }
  }

  return <div className="personal-video-downloads">
    <button className="secondary direct-video-download" type="button" disabled={!!busy || backupActive}
      title={backupActive ? "请先暂停备用下载" : undefined} onClick={()=>void handle("download")}>
      <Download size={14}/>{busy === "download" ? "获取中…" : "高速下载"}
    </button>
    <button type="button" className="secondary" title="持有临时链接的人无需登录即可下载，请仅发给可信的人"
      disabled={!!busy} onClick={()=>void handle("copy")}>
      <Link2 size={14}/>{busy === "copy" ? "获取中…" : "复制链接"}
    </button>
    {renderBackup(switchToBackup)}
    {notice && <small role="status">{notice}</small>}
    {manual && <input readOnly aria-label="临时下载链接" value={manual} onFocus={e=>e.currentTarget.select()} />}
  </div>;
}

type Job = { file: VideoDownload; controller?: AbortController };
type Status = { percent: number; retrying?: boolean; message?: string; fallback?: boolean };

function saveVideo(file: Blob, filename: string) {
  const link = document.createElement("a");
  link.download = filename;
  link.href = URL.createObjectURL(file);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

// The account workspace owns transfers so filtering history won't interrupt
// them. Changing the signed-in account unmounts that workspace.
export function useVideoDownloads(account: string) {
  const jobs = useRef(new Map<string, Job>());
  const [status, setStatus] = useState<Record<string, Status>>({});
  useEffect(() => {
    const active = jobs.current;
    return () => {
      active.forEach(job => job.controller?.abort());
      active.clear();
    };
  }, [account]);

  const update = (id: string, value: Status) => setStatus(current => ({...current, [id]: value}));

  function discard(id: string) {
    jobs.current.get(id)?.controller?.abort();
    jobs.current.delete(id);
    update(id, {percent: 0});
  }

  async function start(id: string, filename: string, canvasId?: string) {
    const job: Job = jobs.current.get(id) || {file: new VideoDownload(id, account, canvasId)};
    if (job.controller) return;
    const controller = new AbortController();
    job.controller = controller;
    jobs.current.set(id, job);
    let percent = status[id]?.percent || 0;
    let retrying = false;
    update(id, {percent});
    try {
      const file = await job.file.run(controller.signal, (next, retry) => {
        if (controller.signal.aborted || (percent === next && retrying === retry)) return;
        percent = next;
        retrying = retry;
        update(id, {percent, retrying});
      });
      controller.signal.throwIfAborted();
      saveVideo(file, filename);
      jobs.current.delete(id);
      update(id, {percent: 0, message: "已交给浏览器保存"});
    } catch (error) {
      if (jobs.current.get(id) !== job) return;
      if (controller.signal.aborted) {
        update(id, {percent, message: "已暂停"});
      } else if (error instanceof InvalidVideoDownload) {
        jobs.current.delete(id);
        update(id, {percent: 0, message: error.message, fallback: true});
      } else {
        update(id, {percent, message: "网络中断，可继续下载", fallback: true});
      }
    } finally {
      job.controller = undefined;
    }
  }

  return function downloadButton(id: string, url: string, options: {
    label?: string; canvasId?: string; personal?: boolean;
  } = {}) {
    const { canvasId, personal, label = personal ? "备用下载" : "下载视频" } = options;
    const filename = (canvasId ? "video-canvas-" : "seedance-") + id + ".mp4";
    const local = url === videoMediaPath(id, canvasId);
    const job = jobs.current.get(id);
    const state = status[id];
    function renderButton(onStart?: () => void) {
      const direct = <a key={id} className="secondary" onClick={onStart} href={local ? url + "?download=1" : url} download={filename}>
        <Download size={15}/>{state?.fallback ? "浏览器下载" : label}</a>;
      if (!local || typeof AbortSignal.any !== "function") return direct;
      return <div key={id} className="video-download">
        {job?.controller
          ? <button className="secondary" type="button" onClick={() => job.controller?.abort()}><Pause size={15}/>暂停下载</button>
          : <button className="secondary" type="button" onClick={() => { onStart?.(); void start(id, filename, canvasId); }}><Download size={15}/>{job ? "继续下载" : label}</button>}
        {job && <>
          <progress aria-label="视频下载进度" value={state?.percent || 0} max={100}/>
          <span>{state?.percent || 0}%</span>
          <button className="icon-button" type="button" aria-label="取消下载" title="取消下载" onClick={() => discard(id)}><X size={15}/></button>
        </>}
        <span role="status">{state?.retrying ? "连接中断，正在续传…" : state?.message}</span>
        {state?.fallback && direct}
      </div>;
    }
    return personal
      ? <PersonalVideoDownloads key={account + ":" + id} id={id} account={account} backupActive={!!job?.controller} renderBackup={renderButton}/>
      : renderButton();
  };
}
