import { validateVolcanoVideoQuery, volcanoVideoPayloadFor, volcanoVideoStatus, volcanoVideoUrlFrom } from "./volcanoVideo.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const QUERY_RETRY_DELAYS = [1000, 2000, 4000];

const AMBIGUOUS_SUBMISSION_WARNING = "上游是否已接单还不确定。请先核对上游任务记录，以免重复生成和计费。";
const PROVIDER_URL_WARNING = "The provider video URL expires in 24 hours; save it locally if you need it later.";

function errorMessage(error, fallback) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isSubmissionRejection(error) {
  const status = Number(error?.statusCode ?? error?.status);
  return Number.isInteger(status) && status >= 400 && status < 500 && status !== 408;
}

function isLocallyCancelled(task) {
  return task?.status === "cancelled" || task?.status === "cancel_requested";
}

function isTransientQueryError(error) {
  const status = Number(error?.statusCode ?? error?.status);
  // Transport errors and unusable successful responses have no HTTP error status.
  return !status || status === 408 || status === 429 || (status >= 500 && status < 600);
}

function providerFields(response, fallbackStatus) {
  const data = response && typeof response === "object" ? response : {};
  const providerStatus = data.status ?? fallbackStatus;
  const fields = {
    providerStatus: String(providerStatus || "running"),
    providerResponse: data,
    warning: "",
  };
  const usage = data.usage ?? data.usage_tokens ?? data.usageTokens;
  if (usage && typeof usage === "object") fields.providerUsage = usage;
  for (const key of ["usage", "usage_tokens", "usageTokens"]) {
    if (Object.hasOwn(data, key)) fields[key] = data[key];
  }
  return fields;
}

function makeReport(task, extra = {}) {
  return {
    taskId: task.id,
    status: task.status,
    ...(task.providerTaskId ? { providerTaskId: task.providerTaskId } : {}),
    ...(task.submissionUncertain !== undefined ? { submissionUncertain: task.submissionUncertain } : {}),
    ...(task.resumeAvailable !== undefined ? { resumeAvailable: task.resumeAvailable } : {}),
    ...(task.warning ? { warning: task.warning } : {}),
    ...(task.error ? { error: task.error } : {}),
    ...extra,
  };
}

export async function runVolcanoVideoTask({
  task,
  client,
  getTask,
  patchTask,
  storeResult,
  safetyIdentifier,
  findExistingSubmission,
  loadFirstFrameDataUrl = async () => "",
  resolveReferenceUrl = async (reference) => reference?.url || "",
  payloadFor = volcanoVideoPayloadFor,
  pollIntervalMs = 10_000,
  maxRuntimeMs = 172_800_000,
  wait = delay,
}) {
  let localTask = task;

  async function refreshTask() {
    const latest = await getTask(task.id);
    if (latest) localTask = latest;
    return localTask;
  }

  async function patch(changes) {
    localTask = { ...localTask, ...changes };
    const updated = await patchTask(task.id, changes);
    if (updated && typeof updated === "object") localTask = updated;
    return localTask;
  }

  async function finishCancellation() {
    if (localTask.status === "cancel_requested") {
      await patch({ status: "cancelled", resumeAvailable: false, retryable: false });
    }
    return makeReport(localTask);
  }

  if (isLocallyCancelled(await refreshTask())) return finishCancellation();

  let providerTaskId = localTask.providerTaskId;
  let queryImmediately = Boolean(providerTaskId && localTask.resumeAvailable);
  let firstResponse = null;
  let firstResponseFallbackStatus = localTask.providerStatus || "running";

  if (!providerTaskId && localTask.submissionStartedAt) {
    const error = "Ambiguous Seedance submission: it was marked started, but no provider task ID was saved.";
    await patch({ status: "error", error, warning: AMBIGUOUS_SUBMISSION_WARNING, submissionUncertain: true });
    return makeReport(localTask);
  }

  if (!providerTaskId) {
    let payload;
    try {
      const firstFrameDataUrl = localTask.input?.firstFrameImage
        ? await loadFirstFrameDataUrl(localTask.input.firstFrameImage, 0)
        : "";
      const referenceDataUrls = await Promise.all((localTask.input?.referenceImages || []).map((image, index) => loadFirstFrameDataUrl(image, index + 1)));
      const resolvedReferences = await Promise.all((localTask.input?.references || []).map((reference) => resolveReferenceUrl(reference, localTask)));
      payload = payloadFor(localTask.input, safetyIdentifier, firstFrameDataUrl, referenceDataUrls, resolvedReferences);
    } catch (error) {
      await patch({ status: "error", error: errorMessage(error, "Invalid Seedance video input."), submissionUncertain: false });
      return makeReport(localTask);
    }

    const submissionStartedAt = new Date().toISOString();
    await patch({ status: "running", submissionStartedAt, warning: "" });
    if (isLocallyCancelled(await refreshTask())) return finishCancellation();

    let submissionError;
    try {
      firstResponse = await client.createTask(payload);
    } catch (error) {
      submissionError = error;
    }

    providerTaskId = firstResponse?.id ?? firstResponse?.task_id;
    const uncertain = !providerTaskId && !isSubmissionRejection(submissionError);
    // A timeout can lose a receipt after the provider has already accepted the task.
    // Only query the original channel. Never issue another create request here.
    if (uncertain && localTask.submissionTag && findExistingSubmission && !isLocallyCancelled(await refreshTask())) {
      try {
        providerTaskId = await findExistingSubmission(localTask, client);
        if (providerTaskId) {
          firstResponse = null;
          queryImmediately = true;
        }
      } catch { /* Keep the original submission error and the manual check action. */ }
    }
    if (!providerTaskId && submissionError) {
      const error = submissionError;
      const statusCode = Number(error?.statusCode);
      const providerCode = String(error?.providerCode || "").trim();
      const diagnostic = [Number.isInteger(statusCode) && statusCode >= 100 ? `HTTP ${statusCode}` : "", providerCode].filter(Boolean).join(" · ");
      await patch({
        status: "error",
        error: `${errorMessage(error, "Seedance task submission failed.")}${diagnostic ? ` (${diagnostic})` : ""}`,
        submissionUncertain: uncertain,
        retryable: !uncertain,
        ...(uncertain ? { warning: AMBIGUOUS_SUBMISSION_WARNING } : { warning: "" }),
      });
      return makeReport(localTask);
    }

    if (!providerTaskId) {
      await patch({
        ...providerFields(firstResponse, "queued"),
        status: "error",
        error: "未收到上游任务编号，暂时无法确认是否接单。",
        warning: AMBIGUOUS_SUBMISSION_WARNING,
        submissionUncertain: true,
        retryable: false,
      });
      return makeReport(localTask);
    }

    firstResponseFallbackStatus = "queued";
    const fields = providerFields(firstResponse, firstResponseFallbackStatus);
    const cancelledAfterSubmit = isLocallyCancelled(await refreshTask());
    const submissionChanges = {
      providerTaskId: String(providerTaskId),
      ...fields,
      submissionUncertain: false,
    };
    if (localTask.status === "cancel_requested") submissionChanges.status = "cancelled";
    else if (!cancelledAfterSubmit) submissionChanges.status = volcanoVideoStatus(fields.providerStatus.toLowerCase()) === "queued" ? "queued" : "running";
    await patch(submissionChanges);
    if (cancelledAfterSubmit) return makeReport(localTask);
  }

  const submittedAt = Date.parse(localTask.submissionStartedAt || "");
  const startedAt = Number.isFinite(submittedAt) ? submittedAt : Date.now();
  const deadline = startedAt + Math.max(0, Number(maxRuntimeMs) || 0);
  const pollInterval = Math.max(0, Number(pollIntervalMs) || 0);

  async function finishRuntimeLimit() {
    const error = "Seedance task exceeded the maximum runtime.";
    await patch({ status: "error", error, warning: "", resumeAvailable: Boolean(providerTaskId), retryable: false });
    return makeReport(localTask);
  }

  async function applyProviderResponse(response, fallbackStatus) {
    const fields = providerFields(response, fallbackStatus);
    const status = volcanoVideoStatus(fields.providerStatus.toLowerCase());
    const videoUrl = status === "done" ? volcanoVideoUrlFrom(response) : "";
    await patch({
      ...fields, status: status === "done" ? "running" : status, error: "",
      resumeAvailable: Boolean(videoUrl), retryable: false,
      ...(videoUrl ? { providerVideoUrl: videoUrl } : {}),
    });

    if (status === "done") {
      if (!videoUrl) {
        const error = "Seedance reported success but did not return a video URL.";
        await patch({ status: "error", error, resumeAvailable: true, retryable: false });
        return makeReport(localTask);
      }

      let storedUrl;
      try {
        storedUrl = await storeResult(task.id, videoUrl);
      } catch (error) {
        await patch({
          status: "error",
          error: errorMessage(error, "Could not store the Seedance video result."),
          warning: "视频已在上游生成，但本地保存失败；可恢复保存，不会重新提交生成任务。",
          resumeAvailable: true,
          retryable: false,
        });
        return makeReport(localTask);
      }

      const resultUrl = typeof storedUrl === "string" && storedUrl ? storedUrl : videoUrl;
      const warning = resultUrl === videoUrl ? PROVIDER_URL_WARNING : "";
      await patch({ status: "done", results: [{ url: resultUrl }], error: "", warning, providerResponse: null, providerVideoUrl: null, resumeAvailable: false, retryable: false });
      return makeReport(localTask, { resultUrl });
    }

    if (status === "error") {
      const providerError = response?.error?.message || response?.message;
      const error = providerError || `Seedance task ${fields.providerStatus}.`;
      await patch({ status: "error", error, resumeAvailable: false, retryable: true });
      return makeReport(localTask);
    }

    if (status === "cancelled") {
      await patch({ status: "cancelled", error: "" });
      return makeReport(localTask);
    }

    return null;
  }

  let response = firstResponse;
  let fallbackStatus = firstResponseFallbackStatus;
  let queryFailures = 0;
  // A manual resume can refresh an expired URL after the polling deadline.
  // Give that one query its retry budget without restarting the polling clock.
  const lateResume = queryImmediately && Date.now() >= deadline;
  while (true) {
    if (response) {
      if (isLocallyCancelled(await refreshTask())) return finishCancellation();
      const report = await applyProviderResponse(response, fallbackStatus);
      if (report) return report;
      response = null;
    }

    const queryDeadline = queryImmediately && lateResume ? Infinity : deadline;
    if (!queryImmediately || queryFailures > 0) {
      const remainingMs = queryDeadline - Date.now();
      if (remainingMs <= 0) return finishRuntimeLimit();
      const waitMs = queryFailures ? QUERY_RETRY_DELAYS[queryFailures - 1] : pollInterval;
      await wait(Math.min(waitMs, remainingMs));
    }
    if (isLocallyCancelled(await refreshTask())) return finishCancellation();
    if (Date.now() >= queryDeadline) return finishRuntimeLimit();

    try {
      response = validateVolcanoVideoQuery(await client.getTask(providerTaskId), providerTaskId);
      fallbackStatus = "running";
      queryImmediately = false;
      queryFailures = 0;
    } catch (error) {
      if (isLocallyCancelled(await refreshTask())) return finishCancellation();
      if (isTransientQueryError(error) && queryFailures < QUERY_RETRY_DELAYS.length) {
        queryFailures++;
        continue;
      }
      await patch({
        status: "error",
        error: "上游任务查询中断。" + errorMessage(error, ""),
        warning: "可恢复查询现有上游任务，不会重新提交生成。",
        resumeAvailable: Boolean(providerTaskId),
        retryable: false,
      });
      return makeReport(localTask);
    }
  }
}
