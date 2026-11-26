export function canUseVolcanoVideo(user) {
  return user?.role === "admin" || user?.volcanoVideoEnabled === true;
}

export function isVolcanoVideoTaskInput(input) {
  return input?.kind === "video" && input.provider === "volcano-official";
}

export function isVolcanoVideoTask(task) {
  return task?.kind === "video" && task.input?.provider === "volcano-official";
}

export function withVolcanoVideoAccess(user, enabled) {
  if (!user || typeof user !== "object") throw new TypeError("A user record is required.");
  return {
    ...user,
    volcanoVideoEnabled: user.role === "admin" || enabled === true,
  };
}
