import { createHash } from "node:crypto";
import { withVolcanoVideoAccess } from "./volcanoVideoAccess.mjs";

const slots = ["1", "2", "3", "4", "5"];
const shared = "shared";

function error(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function configuredKeys(env) {
  return new Map([shared, ...slots].map((id) => {
    const name = id === shared ? "ARK_API_KEY" : `ARK_VIDEO_API_KEY_${id}`;
    return [id, String(env[name] || "").trim()];
  }));
}

function keyStatus(keys, id) {
  const key = keys.get(id);
  if (!key) return "missing";
  for (const [otherId, otherKey] of keys) {
    if (otherId !== id && otherKey === key) return "duplicate";
  }
  return "ready";
}

function keyVersion(key) {
  return createHash("sha256").update(key).digest("hex");
}

export function describeVolcanoVideoKeys(env, users) {
  const keys = configuredKeys(env);
  return {
    slots: slots.map((id) => ({
      id,
      status: keyStatus(keys, id),
      accountId: users.find((user) => user.volcanoVideoKeySlot === id)?.accountId ?? null,
    })),
    accounts: users.map(({ accountId, username }) => ({ accountId, username })),
  };
}

export function assignVolcanoVideoKey(users, id, accountId) {
  if (!slots.includes(id) || (accountId !== null && typeof accountId !== "string")) {
    throw error(400, "请选择有效的密钥编号和账号。");
  }
  const owner = users.find((user) => user.volcanoVideoKeySlot === id);
  if (accountId === null) {
    return users.map((user) => user === owner ? { ...user, volcanoVideoKeySlot: null } : user);
  }
  const target = users.find((user) => user.accountId === accountId);
  if (!target) throw error(404, "该工作台账号不存在。");
  if (owner && owner !== target) throw error(409, "此密钥已分配给其他账号，请先解除原绑定。");
  if (target.volcanoVideoKeySlot && target.volcanoVideoKeySlot !== id) {
    throw error(409, "该账号已绑定其他密钥，请先解除原绑定。");
  }
  return users.map((user) => user === target ? {
    ...withVolcanoVideoAccess(user, true),
    volcanoVideoKeySlot: id,
  } : user);
}

export function selectVolcanoVideoKey(env, accountId, users) {
  const keys = configuredKeys(env);
  const account = users.find((user) => user.accountId === accountId);
  const slot = account?.volcanoVideoKeySlot;
  const needsAssignment = !account || account.volcanoVideoKeySlot === null
    || (!keys.get(shared) && slots.some((id) => keys.get(id)));
  if (!slot && needsAssignment) throw error(503, "你的账号尚未分配火山视频密钥，请联系管理员。");
  const id = slot || shared;
  const status = keyStatus(keys, id);
  if (status === "missing") throw error(503, "该火山视频密钥尚未配置，请联系管理员。");
  if (status === "duplicate") throw error(503, "火山视频密钥配置重复，请联系管理员更换。");
  return { id, version: keyVersion(keys.get(id)) };
}

export function keyForVolcanoTask(env, credential) {
  const keys = configuredKeys(env);
  // Tasks written before credential selection used the shared key.
  const key = keys.get(credential?.id ?? shared);
  if (!key || (credential && credential.version !== keyVersion(key))) {
    throw Object.assign(error(503, "该任务的原密钥已不可用，请联系管理员恢复原密钥。"), {
      code: "VOLCANO_KEY_UNAVAILABLE",
    });
  }
  return key;
}
