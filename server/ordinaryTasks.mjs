import { mergeResultUrls, recoveryPredictionIds } from "./predictionResults.mjs";

export function taskSlots(task) {
  if (Array.isArray(task.predictionSlots)) return structuredClone(task.predictionSlots);
  return recoveryPredictionIds(task).map(id => ({id, state:"query"}));
}

function blocked(message) {
  throw Object.assign(new Error(message), {statusCode:409});
}

function requireOrdinary(task) {
  if (!["video","image"].includes(task.kind) || task.input?.provider === "volcano-official" ||
      task.suiteId || task.remixProjectId) blocked("请在原工作区操作此任务。");
}

// A retry is either a read of existing IDs, or one new child with just the missing work.
// Callers have already verified ownership. Keep lookup, creation and enqueue synchronous.
export function retryOrdinary(task, {list, patch, create, enqueue}) {
  requireOrdinary(task);
  if (task.status !== "error") blocked("只能重试失败的任务，请刷新任务记录。");
  const child = list().find(item => item.retryOf === task.id && item.accountId === task.accountId);
  if (child) return child;
  const slots = taskSlots(task);
  if (slots.some(s => s.state === "query" && s.id)) {
    const pending = patch(task.id, {status:"queued", error:"", resumeAvailable:false, retryable:false});
    enqueue(pending);
    return pending;
  }
  if (task.submissionUncertain || slots.some(s => s.state === "submitting")) {
    blocked("上游接单状态待核对，请勿重复提交。");
  }
  const total = expectedCount(task);
  const remaining = total - slots.filter(s => s.state === "done").length;
  if (remaining < 1 || task.retryable === false || (!slots.length && task.results?.length)) {
    blocked("没有已确认可补生成的任务。");
  }
  const input = total > 1 ? {...task.input, count:remaining} : task.input;
  const retry = create({kind:task.kind, input, expectedPredictionCount:remaining, retryOf:task.id,
    status:"queued", results:[], error:"", predictionId:null, predictionIds:[]});
  enqueue(retry);
  return retry;
}

export function cancelOrdinary(task, patch) {
  requireOrdinary(task);
  if (!["queued","running"].includes(task.status)) return task;
  const status = task.status === "queued" ? "cancelled" : "cancel_requested";
  return patch(task.id, {status, cancelledAt:new Date().toISOString()}, true);
}

function expectedCount(task) {
  return Math.min(8, Math.max(1, Math.trunc(Number(task.expectedPredictionCount) || 1)));
}

export async function runOrdinaryTask(task, {read, patch, prepare, submit, poll}) {
  const slots = taskSlots(task);
  const expected = expectedCount(task);
  const recovering = slots.length > 0;
  const cancelled = () => !["running","queued"].includes(read(task.id)?.status);
  const save = (changes = {}, terminal = false) => {
    const predictionIds = [...new Set(slots.map(s => s.id).filter(Boolean))];
    const results = mergeResultUrls(task.results, slots.flatMap(s => s.urls || [])).map(url => ({url}));
    return patch(task.id, {predictionSlots:slots, predictionIds, predictionId:predictionIds[0] || null, results, ...changes}, terminal);
  };
  if (task.status === "cancel_requested") return save({status:"cancelled"}, true);
  if (!["queued","running"].includes(task.status)) return;
  // A legacy worker could exit after a paid POST without recording its receipt.
  const uncertainLegacy = !task.predictionSlots && (task.submissionUncertain ||
    (task.status === "running" && !recovering) || (recovering && slots.length < expected));
  if (uncertainLegacy) slots.push({state:"submitting"});
  save({status:"running",error:""});
  let detail = "";
  if (!slots.length) {
    try {
      const prepared = await prepare(task);
      for (let i = 0; i < expected && !cancelled(); i++) {
        // Any interruption between these writes must leave a reviewable marker.
        const slot = {state:"submitting"};
        slots.push(slot);
        save();
        try {
          const result = await submit(prepared);
          if (result.id) slot.id = result.id;
          if (result.images?.length) Object.assign(slot, {state:"done",urls:result.images});
          else if (result.id) slot.state = "query";
          else throw new Error("没有收到上游任务编号。");
        } catch (error) {
          if (error?.rejectedBeforeAcceptance) slot.state = "failed";
          detail = error.message;
          save();
          break;
        }
        save();
      }
    } catch (error) {
      detail = error.message;
    }
  }

  // Every settled prediction commits its own results. Other polls must finish
  // even if one failed, and live commits retain submission order.
  await Promise.all(slots.filter(slot => slot.state === "query").map(async slot => {
    try {
      const urls = await poll(slot.id, task.input);
      if (!urls?.length) throw new Error("未收到生成结果。");
      Object.assign(slot, {state:"done",urls});
    } catch (error) {
      if (error?.predictionFailed) slot.state = "failed";
      detail ||= error.message;
    }
    save();
  }));
  const submissionUncertain = slots.some(s => s.state === "submitting");
  const resumeAvailable = slots.some(s => s.state === "query");
  const remaining = Math.max(0, expected - slots.filter(s => s.state === "done").length);
  const retryable = !submissionUncertain && !resumeAvailable && remaining > 0;
  const status = cancelled() ? "cancelled" : remaining || submissionUncertain || resumeAvailable ? "error" : "done";
  let error = "";
  if (status === "error") {
    if (submissionUncertain) error = "上游是否接单待核对，请勿重复提交。";
    else if (resumeAvailable) error = "上游结果暂未确认，可恢复查询原任务，无需重新生成。";
    else error = detail || "部分任务未完成，可单独补生成。";
    if (remaining && remaining < expected) error = `已保留 ${expected - remaining}/${expected} 项结果。` + error;
  }
  return save({status, error, submissionUncertain, resumeAvailable, retryable, retryCount:retryable ? remaining : 0}, true);
}
