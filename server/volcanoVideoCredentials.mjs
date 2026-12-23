import { randomUUID } from "node:crypto";
import { cleanVolcanoAccountKey } from "./volcanoVideoAccountKeys.mjs";
import { CME_VIDEO_API_BASE_URL, VOLCANO_VIDEO_API_BASE_URL, cmeVideoFetch } from "./volcanoVideo.mjs";

const failure = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const channel = user => user.volcanoAccountKeyProvider === "cme" ? "cme" : "ark";
const changed = () => failure(409, "账号或 Key 已发生变化，请刷新后重试。");

export async function verifyVideoKey(key, provider, request = provider === "cme" ? cmeVideoFetch : fetch) {
  const base = provider === "cme" ? CME_VIDEO_API_BASE_URL : VOLCANO_VIDEO_API_BASE_URL;
  try {
    const result = await request(base + "/api/v3/contents/generations/tasks?page_size=1", {
      method: "GET", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(15000), redirect: "error",
    });
    const body = await result.json().catch(() => null);
    if (!result.ok) throw failure(422, "渠道校验失败（HTTP " + result.status + "），请检查 Key、渠道和任务查询权限。");
    if (!Array.isArray(body?.items)) throw failure(422, "渠道未返回有效的任务列表，未更改绑定。");
  } catch (error) {
    if (error.statusCode === 422) throw error;
    throw failure(503, "暂时无法连接视频渠道，未更改绑定，请稍后重试。");
  }
}

// Each user retains their own authenticated ciphertext. Reusing a binding copies
// the verified key under the new user's identity, never delegates access to them.
export function createVolcanoBindings({ read, write, keys, busy, verify = verifyVideoKey }) {
  const open = user => keys.open(user.accountId, user.volcanoAccountKey);

  function migrate() {
    const users = read();
    const groups = new Map();
    for (const user of users) {
      if (!user.volcanoAccountKey) continue;
      const key = open(user);
      if (user.volcanoBindingId) groups.set(key, user.volcanoBindingId);
    }
    let dirty = false;
    for (const user of users) {
      if ("volcanoVideoKeySlot" in user) {
        delete user.volcanoVideoKeySlot;
        dirty = true;
      }
      if (!user.volcanoAccountKey || user.volcanoBindingId) continue;
      const key = open(user);
      user.volcanoBindingId = groups.get(key) || randomUUID();
      groups.set(key, user.volcanoBindingId);
      dirty = true;
    }
    if (dirty) write(users);
  }

  function select(accountId) {
    const user = read().find(u => u.accountId === accountId);
    if (!user?.volcanoAccountKey) throw failure(403, "当前账号未绑定视频 Key，请联系管理员在用户管理中绑定。");
    open(user);
    return { id: "account", version: user.volcanoAccountKey.version, provider: channel(user) };
  }

  function forTask(accountId, credential) {
    const user = read().find(u => u.accountId === accountId);
    if (credential?.id !== "account" || !user?.volcanoAccountKey || !credential.version ||
        credential.version !== user.volcanoAccountKey.version || (credential.provider || "ark") !== channel(user)) {
      throw Object.assign(failure(409, "原任务的 Key 已不可用，无法使用其他 Key 查询。请联系管理员核对。"), { code: "VOLCANO_KEY_UNAVAILABLE" });
    }
    return open(user);
  }

  async function update(username, body) {
    const initial = read();
    const before = initial.find(u => u.username === username);
    if (!before) throw failure(404, "用户不存在。");
    if (body?.accountId && body.accountId !== before.accountId) throw changed();
    if (body?.expectedBindingId !== undefined && body.expectedBindingId !== (before.volcanoBindingId ?? null)) throw changed();
    const remove = body?.unbind === true;
    if ([remove, body?.verify === true, Boolean(body?.bindingId), Boolean(body?.apiKey)].filter(Boolean).length !== 1) {
      throw failure(400, "请选择一种绑定操作。");
    }
    let key, provider;
    if (!remove) {
      const source = body.verify === true ? before : initial.find(u => body.bindingId && u.volcanoBindingId === body.bindingId);
      if (body.apiKey) {
        key = cleanVolcanoAccountKey(body.apiKey);
        provider = body.provider;
        if (!["cme","ark"].includes(provider)) throw failure(400, "请选择移动云 MoMA 或火山方舟。");
        if (initial.some(u => u.volcanoAccountKey && open(u) === key && channel(u) !== provider)) {
          throw failure(409, "该 Key 已绑定到其他渠道，请核对渠道。");
        }
      } else {
        if (!source?.volcanoAccountKey) throw changed();
        key = open(source);
        provider = channel(source);
      }
      await verify(key, provider);
    }
    // Reload after network I/O so login timestamps, module edits and other
    // administrators' changes cannot be lost to an old snapshot.
    const users = read();
    const target = users.find(u => u.accountId === before.accountId);
    if (!target || target.volcanoAccountKey?.version !== before.volcanoAccountKey?.version) throw changed();
    const same = !remove && target.volcanoAccountKey && open(target) === key && channel(target) === provider;
    if (!same && target.volcanoAccountKey && busy(target.accountId)) throw failure(409, "仍有任务在执行或等待恢复，请处理后再修改绑定。");
    const updated = { ...target };
    if (remove) {
      delete updated.volcanoAccountKey;
      delete updated.volcanoAccountKeyProvider;
      delete updated.volcanoBindingId;
      delete updated.volcanoKeyVerifiedAt;
    } else {
      const match = users.find(u => u.volcanoAccountKey && open(u) === key);
      if ((body.bindingId && match?.volcanoBindingId !== body.bindingId) || (match && channel(match) !== provider)) throw changed();
      if (!same) updated.volcanoAccountKey = keys.seal(target.accountId, key);
      updated.volcanoAccountKeyProvider = provider;
      updated.volcanoBindingId = match?.volcanoBindingId || randomUUID();
      updated.volcanoKeyVerifiedAt = new Date().toISOString();
    }
    write(users.map(u => u === target ? updated : u));
    return { configured: !remove, verifiedAt: updated.volcanoKeyVerifiedAt };
  }

  return { migrate, select, forTask, update, describe: () => read().map(user => ({
    ...user, volcanoAccountKeyConfigured: Boolean(user.volcanoAccountKey),
    volcanoAccountKeyProvider: user.volcanoAccountKey ? channel(user) : undefined,
  })) };
}

export function blocksBindingChange(task) {
  if (["queued","running","cancel_requested"].includes(task.status)) return true;
  return task.status === "error" && task.volcanoCredential?.id === "account" &&
    Boolean(task.resumeAvailable || (task.submissionUncertain && !task.reviewClosedAt));
}
