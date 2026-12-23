import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pruneVideoCanvasExports } from "./videoCanvasExport.mjs";

export function recoverSuites(tasks, suites, enqueue, patchChild = tasks.patch.bind(tasks)) {
  const interrupted = "套图生成中断，请先核对已有结果，再重试未完成的画面。";
  const active = tasks.list().filter(t=>t.suiteId && ["queued","running"].includes(t.status));
  const bySuite = new Map();
  for (const task of active) {
    if (!bySuite.has(task.suiteId)) bySuite.set(task.suiteId,[]);
    bySuite.get(task.suiteId).push(task);
  }
  for (const suite of suites.list()) {
    const group = bySuite.get(suite.id) || [];
    bySuite.delete(suite.id);
    const interruptedWork = suite.status === "running" || group.some(t=>t.status==="running") ||
      (suite.items || []).some(item=>item.status==="running");
    const queued = group.find(t=>t.kind==="suite" && t.status==="queued");
    const resume = suite.status==="queued" && !interruptedWork && queued;
    const error = suite.error || interrupted;
    if (suite.status!=="done" && !resume && (interruptedWork || suite.status==="queued" ||
        (suite.items || []).some(item=>item.status==="queued"))) {
      suites.patch(suite.id, {
        status:"error", error,
        items:(suite.items || []).map(item=>["queued","running"].includes(item.status) ? {...item,status:"error",error} : item),
      });
    }
    for (const task of group) {
      if (task.kind !== "suite") patchChild(task.id,{status:"error",error});
      else if (task === resume) enqueue(task);
      else if (task.kind==="suite" && suite.status==="done") tasks.patch(task.id,{status:"done",error:""});
      else tasks.patch(task.id,{status:"error",error:resume ? "已合并重复排队任务。" : error});
    }
  }
  for (const group of bySuite.values()) for (const task of group) {
    const patch = task.kind === "suite" ? tasks.patch.bind(tasks) : patchChild;
    patch(task.id,{status:"error",error:"原套图已删除。"});
  }
}

const lifetime = 30*86400000;
export function restoreExports(root, store, canvases) {
  pruneVideoCanvasExports(root);
  const jobs = new Map(store.list().map(job=>[job.id,job]));
  const owners = new Map(canvases.map(c=>[c.id,c.accountId]));
  for (const file of existsSync(root) ? readdirSync(root) : []) {
    const parts = /^([a-f0-9]{32})-([a-f0-9]{32})\.mp4$/.exec(file);
    if (!parts || !owners.get(parts[1])) continue;
    const [,canvasId,id] = parts;
    const current = jobs.get(id);
    if (current && (current.status==="done" || current.accountId!==owners.get(canvasId) || current.canvasId!==canvasId)) continue;
    const { mtimeMs, size } = statSync(join(root,file));
    if (!size) continue;
    const job = { id,canvasId,accountId:owners.get(canvasId),status:"done",createdAt:new Date(mtimeMs).toISOString(),
      expiresAt:new Date(mtimeMs+lifetime).toISOString(),url:"/workbench/volcano-video/canvases/"+canvasId+"/exports/"+id+"/media" };
    jobs.set(id,current ? store.patch(id,job) : store.create(job));
  }
  for (const [id,job] of jobs) {
    if (["queued","running"].includes(job.status)) jobs.set(id,store.patch(id,{status:"error",error:"合成因服务重启中断，请重新导出。"}));
  }
  cleanupExports(root, store, jobs);
  return jobs;
}

export function cleanupExports(root, store, jobs) {
  pruneVideoCanvasExports(root);
  for (const [id,job] of jobs) {
    if (["queued","running"].includes(job.status)) continue;
    if ((Date.parse(job.expiresAt) || Date.parse(job.createdAt)+lifetime) <= Date.now() ||
       (job.status==="done" && !existsSync(join(root,job.canvasId+"-"+id+".mp4")))) {
      store.remove(id);
      jobs.delete(id);
    }
  }
}

// A provider can return an account-wide list for all its keys. Accept only
// the random identifier issued for this particular submission and a sane time.
export function matchingSubmission(task, items, tasks) {
  if (!task.submissionTag || !Array.isArray(items)) return null;
  const matches = items.filter(item=>{
    const time = Number(item.created_at) * 1000 || Date.parse(item.created_at);
    return item.id && item.safety_identifier === task.submissionTag && Math.abs(time-Date.parse(task.submissionStartedAt)) < 10*60*1000;
  });
  if (matches.length !== 1 || tasks.some(other=>other.providerTaskId===matches[0].id)) return null;
  return matches[0].id;
}
