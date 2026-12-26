function hasPredictionIds(task) {
  return Boolean(task?.predictionId || task?.providerTaskId) || (Array.isArray(task?.predictionIds) && task.predictionIds.length > 0);
}

export function recoveryAction(task) {
  if (task?.kind === "video" && task.input?.provider === "volcano-official" && task.status === "error" &&
      task.providerTaskId && task.providerVideoUrl && ["succeeded","completed"].includes(task.providerStatus) &&
      task.resumeAvailable && !task.submissionUncertain && !task.downloadRecoveryAttempted &&
      Date.now() - Date.parse(task.createdAt) < 24 * 3600_000) return "resume-download";
  if (task?.status === "queued") return "enqueue";
  // Pass the original running state to the worker so an interrupted POST cannot
  // be mistaken for a fresh job, even for tasks created before slot tracking.
  if (task?.status === "running" && ["image","video"].includes(task.kind)) return "enqueue";
  if (task?.status === "running") return hasPredictionIds(task) ? "enqueue" : "requeue";
  if (task?.status === "cancel_requested") return hasPredictionIds(task) ? "enqueue" : "cancel";
  return "ignore";
}

export class TaskScheduler {
  constructor({ maxConcurrent = 2, run }) {
    this.maxConcurrent = Math.max(1, Number(maxConcurrent) || 2);
    this.run = run;
    this.queues = { image: [], video: [], suite: [] };
    this.active = 0;
    this.lastKind = "suite";
    this.drainScheduled = false;
  }

  enqueue(task) {
    if (task?.kind !== "image" && task?.kind !== "video" && task?.kind !== "suite") throw new Error("Unsupported task kind.");
    this.queues[task.kind].push(task);
    this.scheduleDrain();
  }

  scheduleDrain() {
    if (this.drainScheduled) return;
    this.drainScheduled = true;
    setImmediate(() => {
      this.drainScheduled = false;
      this.drain();
    });
  }

  next() {
    const kinds = Object.keys(this.queues);
    const start = kinds.indexOf(this.lastKind) + 1;
    const order = [...kinds.slice(start), ...kinds.slice(0, start)];
    let task = null;
    for (const kind of order) {
      task = this.queues[kind].shift();
      if (task) break;
    }
    if (task) this.lastKind = task.kind;
    return task;
  }

  drain() {
    while (this.active < this.maxConcurrent) {
      const task = this.next();
      if (!task) return;
      this.active += 1;
      Promise.resolve(this.run(task)).catch(() => undefined).finally(() => { this.active -= 1; this.scheduleDrain(); });
    }
  }

  snapshot() { return { active: this.active, queued: Object.values(this.queues).reduce((sum, queue) => sum + queue.length, 0), image: this.queues.image.length, video: this.queues.video.length, suite: this.queues.suite.length }; }
}
