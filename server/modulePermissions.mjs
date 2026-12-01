export const WORKBENCH_MODULES = Object.freeze([
  "image", "video", "cutout", "print", "suite", "remix", "official-video", "assets",
]);

const LEGACY_MODULES = Object.freeze(["image", "video", "cutout", "print", "suite", "remix"]);

// Existing accounts retain their previous access until an administrator changes it.
export function modulesForUser(user) {
  if (!user || typeof user !== "object") return [];
  if (user.role === "admin" || user.role === "service") return [...WORKBENCH_MODULES];
  if (Array.isArray(user.modules)) {
    const selected = new Set(user.modules);
    return WORKBENCH_MODULES.filter((module) => selected.has(module));
  }
  return [...LEGACY_MODULES, ...(user.volcanoVideoEnabled === true ? ["official-video"] : [])];
}

export function moduleForTask(task) {
  if (task?.remixProjectId) return "remix";
  if (task?.input?.provider === "volcano-official") return "official-video";
  if (task?.kind === "video") return "video";
  if (task?.input?.mode === "product-cutout") return "cutout";
  return task?.input?.preset === "print-extraction" ? "print" : "image";
}

export function canUseModule(user, module) {
  return WORKBENCH_MODULES.includes(module) && modulesForUser(user).includes(module);
}

export function validateModuleSelection(value) {
  return Array.isArray(value) && value.every((module) => typeof module === "string" && WORKBENCH_MODULES.includes(module)) && new Set(value).size === value.length;
}
