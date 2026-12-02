import { canUseModule, modulesForUser } from "./modulePermissions.mjs";

export function canUseVolcanoVideo(user) {
  return canUseModule(user, "official-video");
}

export function isVolcanoVideoTaskInput(input) {
  return input?.kind === "video" && input.provider === "volcano-official";
}

export function isVolcanoVideoTask(task) {
  return task?.kind === "video" && task.input?.provider === "volcano-official";
}

export function withVolcanoVideoAccess(user, enabled) {
  if (!user || typeof user !== "object") throw new TypeError("A user record is required.");
  const modules = modulesForUser(user).filter((module) => module !== "official-video");
  if (enabled === true || user.role === "admin") modules.push("official-video");
  return {
    ...user,
    ...(Array.isArray(user.modules) ? { modules } : {}),
    volcanoVideoEnabled: user.role === "admin" || enabled === true,
  };
}
