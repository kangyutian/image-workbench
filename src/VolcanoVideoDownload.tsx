import { useEffect, useRef, useState } from "react";
import { Download, Pause, X } from "lucide-react";
import { InvalidVideoDownload, VideoDownload, videoMediaPath } from "./lib/volcanoVideoDownload";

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

  return function downloadButton(id: string, url: string, label = "下载视频", canvasId?: string) {
    const filename = (canvasId ? "video-canvas-" : "seedance-") + id + ".mp4";
    const local = url === videoMediaPath(id, canvasId);
    const direct = <a key={id} className="secondary" href={local ? url + "?download=1" : url} download={filename}>
      <Download size={15}/>{status[id]?.fallback ? "浏览器下载" : label}</a>;
    if (!local || typeof AbortSignal.any !== "function") return direct;
    const job = jobs.current.get(id);
    const state = status[id];
    return <div key={id} className="video-download">
      {job?.controller
        ? <button className="secondary" type="button" onClick={() => job.controller?.abort()}><Pause size={15}/>暂停下载</button>
        : <button className="secondary" type="button" onClick={() => void start(id, filename, canvasId)}><Download size={15}/>{job ? "继续下载" : label}</button>}
      {job && <>
        <progress aria-label="视频下载进度" value={state?.percent || 0} max={100}/>
        <span>{state?.percent || 0}%</span>
        <button className="icon-button" type="button" aria-label="取消下载" title="取消下载" onClick={() => discard(id)}><X size={15}/></button>
      </>}
      <span role="status">{state?.retrying ? "连接中断，正在续传…" : state?.message}</span>
      {state?.fallback && direct}
    </div>;
  };
}
