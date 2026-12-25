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

// Apply the reporting boundary on reads only. The original usage ledger is
// retained so a repair or a result recovery cannot reintroduce test spend.
export function billingStart(env = process.env) {
  const day = env.MOMA_SEEDANCE_BILLING_FROM?.trim();
  if (!day) return undefined;
  const ms = Date.parse(day + "T00:00:00+08:00");
  if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(ms) || beijingDay(ms) !== day) {
    throw new Error("火山计费起始日无效，请按 YYYY-MM-DD 设置。");
  }
  return day;
}

export function inBillingPeriod(createdAt, from = billingStart()) {
  return !from || Date.parse(createdAt) >= Date.parse(from + "T00:00:00+08:00");
}

export function validCostMonth(month, today) {
  return typeof month === "string" && /^20\d\d-(0[1-9]|1[0-2])$/.test(month) && month <= today.slice(0,7);
}

function metric() {
  return { tokens:0, rawMicroCny:0, success:0, review:0, unknown:0, unpriced:0, legacy:0 };
}

function periods() {
  return { today:metric(), yesterday:metric(), month:metric(), selected:metric() };
}

function paymentRate(value) {
  if (value === undefined || value === "") return 10000;
  if (!/^[1-9]\d{0,4}$/.test(String(value)) || Number(value)>10000) throw new Error("移动云计价比例配置无效。");
  return Number(value);
}

// The editor can quote locally without sending drafts to the provider. Expose
// only the tariff rows available to this account, using the report's discount.
export function videoEstimatePricing(user, provider, models, payBps = process.env.MOMA_SEEDANCE_PAY_BPS) {
  if (provider !== "cme" || !costScopeAllowed(user, "self")) return undefined;
  try { payBps = paymentRate(payBps); } catch { return undefined; }
  const available = {};
  for (const [id, model] of Object.entries(models)) {
    const tariff = rates.get(id);
    if (!model.apiModelId || !tariff) continue;
    available[id] = Object.fromEntries(Object.entries(tariff).filter(([res]) => model.resolutions.includes(res)));
  }
  return { payBps, rates: available };
}

// MoMA returns completion_tokens. The tariff is in yuan per million tokens,
// so units * tariff is the original, undiscounted amount in micro-yuan.
function priced(value, payBps) {
  return { ...value, microCny:value.rawMicroCny * payBps / 10000 };
}

function charge(entry, task) {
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
  const price = rates.get(entry.modelId)?.[res]?.[hasVideo ? 1 : 0];
  const units = Number(task?.providerUsage?.completion_tokens ?? result.tokens);
  if (!Number.isFinite(price) || !Number.isSafeInteger(units) || units <= 0 ||
      !task || (task.volcanoCredential && channel !== "cme" && task.volcanoCredential.id !== "cme")) {
    result.unpriced = 1;
  } else {
    result.rawMicroCny = units * price;
    result.legacy = Number(!task.volcanoCredential);
  }
  return result;
}

function add(sum, value) {
  for (const key of Object.keys(value)) sum[key] += value[key];
}

function addBucket(map, label, value) {
  if (!map.has(label)) map.set(label,metric());
  add(map.get(label),value);
}

export function videoCostForOwner(task,owner,payBps=process.env.MOMA_SEEDANCE_PAY_BPS,billingFrom=billingStart()) {
  if (!owner?.accountId || owner.accountId!==task.accountId || !costScopeAllowed(owner,"self")) return null;
  if (!inBillingPeriod(task.createdAt,billingFrom)) return null;
  try { payBps = paymentRate(payBps); } catch { return null; }
  const value = charge({status:task.status,modelId:task.input?.modelId,providerTokens:task.providerUsage?.total_tokens},task);
  return priced(value,payBps).microCny || null;
}

export function volcanoReport({entries,getTask,users,actor,scope="self",month,now=new Date(),payBps=process.env.MOMA_SEEDANCE_PAY_BPS,billingFrom=billingStart()}) {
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
  // Remarks belong to the viewer, never to the login or to a billing entry.
  const remarks = scope === "team" ? directory.get(actor.accountId)?.volcanoCostRemarks : null;
  function account(accountId, owner) {
    if (!accounts.has(accountId)) {
      const user = directory.get(accountId);
      accounts.set(accountId, { accountId, username:user?.username ?? owner, deleted:!user,
        ...(typeof remarks?.[accountId] === "string" ? { remark:remarks[accountId] } : {}),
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
    if (billingFrom && day < billingFrom) continue;
    const periodsToAdd = [];
    if (day === date) periodsToAdd.push("today");
    if (day === yesterday) periodsToAdd.push("yesterday");
    if (day.startsWith(thisMonth)) periodsToAdd.push("month");
    if (day.startsWith(selectedMonth)) periodsToAdd.push("selected");
    if (!periodsToAdd.length) continue;
    const task = getTask(entry.taskId);
    const value = charge(entry, task?.accountId === entry.accountId ? task : null);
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
  const pricedPeriods = row => ({
    today:priced(row.today,payBps), yesterday:priced(row.yesterday,payBps),
    month:priced(row.month,payBps), selected:priced(row.selected,payBps),
  });
  return {
    date, selectedMonth, scope, billingFrom, generatedAt:now.toISOString(), totals:pricedPeriods(totals), payBps,
    accounts:[...accounts.values()].map(({days,models,...row})=>({
      ...row,...pricedPeriods(row),
      days:[...days].map(([date,m])=>({date,...priced(m,payBps)})).sort((a,b)=>b.date.localeCompare(a.date)),
      models:[...models].map(([model,m])=>({model,...priced(m,payBps)})),
    })).sort((a,b)=>b.selected.microCny-a.selected.microCny || a.username.localeCompare(b.username)),
  };
}
