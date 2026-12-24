import { canUseModule } from "./modulePermissions.mjs";

export const costAccessLevels = ["none","self","team"];

export function costAccess(user) {
  if (user?.role === "admin") return "team";
  if (user?.role !== "user" || !canUseModule(user, "official-video")) return "none";
  const level = user.volcanoCostAccess ?? "self";
  return costAccessLevels.includes(level) ? level : "none";
}

export function costScopeAllowed(user, scope) {
  const access = costAccess(user);
  return access === "team" && scope === "team" || access !== "none" && scope === "self";
}

// MoMA published CNY per million tokens, [no input video, input video].
// https://ecloud.10086.cn/op-help-center/doc/article/99591
const rates = new Map([
  ["doubao-seedance-2.0", { "480p":[92,56], "720p":[92,56], "1080p":[102,62] }],
  ["doubao-seedance-2.5", { "480p":[140,84], "720p":[140,84], "1080p":[154,92], "4k":[62,38] }],
  ["doubao-seedance-2.5-flash", { "480p":[92,56], "720p":[92,56] }],
]);

export function beijingDay(ms) {
  return new Date(ms + 8 * 3600_000).toISOString().slice(0,10);
}

export function validCostMonth(month, today) {
  return typeof month === "string" && /^20\d\d-(0[1-9]|1[0-2])$/.test(month) && month <= today.slice(0,7);
}

function metric() {
  return { tokens:0, microCny:0, success:0, review:0, unknown:0, unpriced:0, legacy:0 };
}

function periods() {
  return { today:metric(), yesterday:metric(), month:metric(), selected:metric() };
}

function paymentRate(value) {
  if (value === undefined || value === "") return 10000;
  if (!/^[1-9]\d{0,4}$/.test(String(value)) || Number(value)>10000) throw new Error("移动云计价比例配置无效。");
  return Number(value);
}

function priceFen(model, resolution, hasVideo, payBps) {
  const published = rates.get(model)?.[resolution]?.[hasVideo ? 1 : 0];
  const eligible = ["doubao-seedance-2.0","doubao-seedance-2.5"].includes(model)
    && ["480p","720p","1080p"].includes(resolution);
  return Math.round(published * (eligible ? payBps : 10000) / 100);
}

function charge(entry, task, payBps) {
  const result = metric();
  const tokens = entry.providerTokens || (task?.providerTaskId ? Number(task.providerUsage?.total_tokens || task.providerUsage?.completion_tokens) : 0);
  const known = Number.isSafeInteger(tokens) && tokens > 0;
  // A local download failure does not undo a successful, billable generation.
  const generated = task?.providerTaskId && ["succeeded","completed"].includes(task.providerStatus);
  if (entry.status !== "done" && !generated) {
    result.review = Number(known || (task?.submissionUncertain && !task.reviewClosedAt));
    return result;
  }
  result.success = 1;
  if (!known) {
    result.unknown = 1;
    return result;
  }
  result.tokens = tokens;
  const channel = task?.volcanoCredential?.provider;
  const res = String(task?.input?.resolution || "").toLowerCase();
  const hasVideo = Array.isArray(task?.input?.references) && task.input.references.some(ref => ref?.type === "video");
  const price = priceFen(entry.modelId,res,hasVideo,payBps);
  const units = Number(task?.providerUsage?.completion_tokens ?? result.tokens);
  if (!Number.isFinite(price) || !Number.isSafeInteger(units) || units <= 0 ||
      !task || (task.volcanoCredential && channel !== "cme" && task.volcanoCredential.id !== "cme")) {
    result.unpriced = 1;
  } else {
    result.microCny = units * price / 100;
    result.legacy = Number(!task.volcanoCredential);
  }
  return result;
}

function add(sum, value) {
  for (const key of Object.keys(value)) {
    // Keep hundredths of a micro-yuan exact, including across daily subtotals.
    if (key === "microCny") sum[key] = (Math.round(sum[key]*100) + Math.round(value[key]*100))/100;
    else sum[key] += value[key];
  }
}

function addBucket(map, label, value) {
  if (!map.has(label)) map.set(label,metric());
  add(map.get(label),value);
}

export function videoCostForOwner(task,owner,payBps=process.env.MOMA_SEEDANCE_PAY_BPS) {
  if (!owner?.accountId || owner.accountId!==task.accountId || !costScopeAllowed(owner,"self")) return null;
  try { payBps = paymentRate(payBps); } catch { return null; }
  const value = charge({status:task.status,modelId:task.input?.modelId,providerTokens:task.providerUsage?.total_tokens},task,payBps);
  return value.microCny || null;
}

export function volcanoReport({entries,getTask,users,actor,scope="self",month,now=new Date(),payBps=process.env.MOMA_SEEDANCE_PAY_BPS}) {
  if (!actor?.accountId || !costScopeAllowed(actor,scope)) throw new Error("没有费用查看权限。");
  payBps = paymentRate(payBps);
  const date = beijingDay(now.getTime());
  const yesterday = beijingDay(now.getTime()-86_400_000);
  const thisMonth = date.slice(0,7);
  const selectedMonth = month ?? thisMonth;
  if (!validCostMonth(selectedMonth,date)) throw new Error("月份无效。");

  const totals = periods();
  const accounts = new Map();
  const directory = new Map(users.map(u=>[u.accountId,u]));
  function account(accountId, owner) {
    if (!accounts.has(accountId)) {
      const user = directory.get(accountId);
      accounts.set(accountId, { accountId, username:user?.username ?? owner, deleted:!user,
        ...periods(), days:new Map(), models:new Map() });
    }
    return accounts.get(accountId);
  }
  if (scope === "self") account(actor.accountId,actor.username);
  else for (const u of users) if (canUseModule(u,"official-video")) account(u.accountId,u.username);

  for (const entry of entries) {
    if (entry.provider !== "volcano-official" || !entry.accountId ||
        (scope === "self" && entry.accountId !== actor.accountId)) continue;
    const ms = Date.parse(entry.createdAt);
    if (!Number.isFinite(ms) || ms > now.getTime()) continue;
    const day = beijingDay(ms);
    const periodsToAdd = [];
    if (day === date) periodsToAdd.push("today");
    if (day === yesterday) periodsToAdd.push("yesterday");
    if (day.startsWith(thisMonth)) periodsToAdd.push("month");
    if (day.startsWith(selectedMonth)) periodsToAdd.push("selected");
    if (!periodsToAdd.length) continue;
    const task = getTask(entry.taskId);
    const value = charge(entry, task?.accountId === entry.accountId ? task : null,payBps);
    if (!value.success && !value.review) continue;
    const row = account(entry.accountId,entry.owner);
    for (const period of periodsToAdd) {
      add(row[period],value);
      add(totals[period],value);
    }
    if (day.startsWith(selectedMonth)) {
      addBucket(row.days,day,value);
      addBucket(row.models,entry.modelId,value);
    }
  }
  return {
    date, selectedMonth, scope, generatedAt:now.toISOString(), totals, payBps,
    accounts:[...accounts.values()].map(({days,models,...row})=>({
      ...row,
      days:[...days].map(([date,m])=>({date,...m})).sort((a,b)=>b.date.localeCompare(a.date)),
      models:[...models].map(([model,m])=>({model,...m})),
    })).sort((a,b)=>b.selected.microCny-a.selected.microCny || a.username.localeCompare(b.username)),
  };
}
