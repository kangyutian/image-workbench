import { VolcanoAccountKeyAction } from "./VolcanoAccountKeyAction";
import "./volcanoAccountKey.css";
import { FormEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { bindAccount, notifySessionChange, sessionChangedKey, sessionInvalidEvent } from "./lib/accountFetch";
import { BarChart3, Image, Loader2, LogOut, Plus, RefreshCw, ShieldCheck, ShieldOff, Trash2, Users, X } from "lucide-react";
import App from "./App";
import { Wallet } from "lucide-react";
import { AccountFigures, canSeeCosts, CostPermission, useCosts, VolcanoCosts } from "./VolcanoCosts";
import { setCostAccess, type VolcanoCostAccess } from "./authApi";
import { createUser, deleteUser, getCurrentUser, getUsageSummary, listUsers, setUserModules, signIn, signOut, syncUsage, type UsageAccountSummary, type UsageModuleFilter, type UsageSummary, type WorkbenchModule, type WorkbenchRole, type WorkbenchUser } from "./authApi";

const MODULE_OPTIONS: Array<{ id: WorkbenchModule; label: string }> = [
  { id: "image", label: "图片创作" }, { id: "video", label: "视频创作" }, { id: "official-video", label: "火山官方视频" },
  { id: "cutout", label: "产品抠图" }, { id: "print", label: "印花提取" }, { id: "suite", label: "商品套图" },
  { id: "remix", label: "视频再生" }, { id: "assets", label: "素材库" },
];

type View = "workbench" | "users" | "usage" | "costs" | "personal";

function LoginScreen({ onSignedIn, notice }: { onSignedIn: (user: WorkbenchUser) => void; notice:string }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      onSignedIn(await signIn(username, password));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to sign in.");
    } finally {
      setLoading(false);
    }
  }

  return <main className="login-screen"><form className="login-form" onSubmit={submit}>
    <div className="login-mark"><Image size={26} /></div>
    <p className="eyebrow">AI Image Workbench</p><h1>登录工作台</h1>
    {notice && <p role="status" className="inline-error">{notice}</p>}
    <label className="field"><span>用户名</span><input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required /></label>
    <label className="field"><span>密码</span><input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
    {error && <p className="inline-error">{error}</p>}
    <button className="login-submit" disabled={loading}>{loading ? <Loader2 className="spin" size={18} /> : null}登录</button>
  </form></main>;
}

function UserManagement({ currentUser }: { currentUser: WorkbenchUser }) {
  const [users, setUsers] = useState<WorkbenchUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<WorkbenchRole>("user");
  const [saving, setSaving] = useState(false);
  const [newCostAccess, setNewCostAccess] = useState<VolcanoCostAccess>("self");
  const costs = useCosts(currentUser.accountId,"team");
  const [modules, setModules] = useState<WorkbenchModule[]>([]);
  const [accessSaving, setAccessSaving] = useState("");

  async function refresh() {
    setLoading(true); setError("");
    try { setUsers(await listUsers()); } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to load users."); } finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, []);

  async function addUser(event: FormEvent) {
    event.preventDefault(); setSaving(true); setError("");
    try {
      await createUser(username, password, role, modules, newCostAccess);
      setNewCostAccess("self");
      costs.refresh();
      setModules([]);
      setUsername(""); setPassword(""); setRole("user"); setShowCreate(false);
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to create user."); } finally { setSaving(false); }
  }
  async function removeUser(user: WorkbenchUser) {
    if (!window.confirm(`删除用户 ${user.username}？此操作无法撤销。`)) return;
    try { await deleteUser(user.username); await refresh(); } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to delete user."); }
  }
  async function toggleModule(user: WorkbenchUser, module: WorkbenchModule) {
    setAccessSaving(user.username); setError("");
    const current = user.modules || [];
    const next = current.includes(module) ? current.filter(item => item !== module) : [...current, module];
    try { await setUserModules(user.username, next); await refresh(); costs.refresh(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "无法更新模块权限。"); }
    finally { setAccessSaving(""); }
  }
  async function changeCostAccess(user:WorkbenchUser, access:VolcanoCostAccess) {
    setAccessSaving(user.username); setError("");
    try {
      const updated=await setCostAccess(user.accountId,access,currentUser.accountId);
      setUsers(list=>list.map(u=>u.accountId===user.accountId ? {...u,volcanoCostAccess:updated.volcanoCostAccess} : u));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "权限保存失败。"); }
    finally { setAccessSaving(""); }
  }
  const isActive = (user: WorkbenchUser) => user.lastLoginAt && Date.now() - Date.parse(user.lastLoginAt) < 30*86400000;
  const activeUsers = users.filter(isActive).length;
  const totalsById = new Map(costs.report?.accounts.map(a=>[a.accountId,a]));

  return <section className="user-admin" aria-label="用户管理">
    <header className="user-admin-header"><div><p className="eyebrow">Access control</p><h1>用户管理</h1><p>管理工作台用户账号、角色与访问权限。</p></div><div className="admin-only"><ShieldCheck size={17} />仅管理员可操作</div></header>
    <section className="user-summary"><div><span>用户总数</span><strong>{users.length} 人</strong></div><div><span>近 30 天登录</span><strong>{activeUsers} 人</strong></div><button className="create-user-button" onClick={() => { setModules([]); setUsername(""); setPassword(""); setRole("user"); setError(""); setShowCreate(true); }}><Plus size={19} />新增用户</button></section>
    {error && <p className="inline-error">{error}</p>}
    <section className="user-table-wrap">
      <div className="user-table" role="table"><div className="user-row user-table-head" role="row"><span>用户名</span><span>角色</span><span>创建时间</span><span>最近登录</span><span>状态</span><span>模块权限</span><span>火山视频 Key / 操作</span></div>
      {loading ? <div className="user-loading"><Loader2 className="spin" size={20} />正在加载用户</div> : users.map((user) => <div className="user-row" role="row" key={user.username}>
        <strong>{user.username}</strong><span>{user.role === "admin" ? "管理员" : "普通用户"}</span><span>{formatDate(user.createdAt)}</span><span>{user.lastLoginAt ? formatDate(user.lastLoginAt) : "尚未登录"}</span><span>{isActive(user) ? <><i className="status-dot" />活跃</> : user.lastLoginAt ? "近期未登录" : "未登录"}</span><span>{user.role === "admin" ? <small className="admin-default-access">全部模块</small> : <details><summary>配置模块（{(user.modules || []).length}）</summary>{MODULE_OPTIONS.map(option => <label key={option.id} style={{ display: "flex", gap: 6, padding: "4px 0", whiteSpace: "nowrap" }}><input type="checkbox" checked={(user.modules || []).includes(option.id)} disabled={accessSaving === user.username} onChange={() => void toggleModule(user, option.id)} />{option.label}</label>)}</details>}
          {user.role==="user" && user.modules?.includes("official-video") &&
            <CostPermission value={user.volcanoCostAccess??"self"} label={user.username} disabled={!!accessSaving}
              onChange={access=>void changeCostAccess(user,access)}/>}
        </span><span className="user-row-actions"><VolcanoAccountKeyAction user={user} users={users} refresh={refresh} />{user.username !== currentUser.username && <button className="icon-danger" title={`删除 ${user.username}`} onClick={() => void removeUser(user)}><Trash2 size={17} /></button>}</span>
        {totalsById.has(user.accountId) && <div className="cost-user-line" aria-label={user.username+" 火山费用"}>
          <strong>火山视频</strong><AccountFigures row={totalsById.get(user.accountId)!}/>
        </div>}
      </div>)}</div>
      {costs.error && <p role="alert">{costs.error}</p>}
      <p className="cost-user-hint">火山费用按北京时间统计。全团队权限可查看所有火山账号的用量与预估金额。* 仅汇总可估算的金额，详见火山费用。</p>
    </section>
    {showCreate && <div className="modal-backdrop" role="presentation"><form className="user-dialog" role="dialog" aria-label="新增用户" aria-modal="true" onSubmit={addUser}><header><div><p className="eyebrow">New user</p><h2>新增用户</h2></div><button type="button" className="icon-button" title="关闭" onClick={() => setShowCreate(false)}><X size={19} /></button></header><label className="field"><span>用户名</span><input value={username} onChange={(event) => setUsername(event.target.value)} pattern="[A-Za-z0-9_.-]{3,48}" required /></label><label className="field"><span>初始密码</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={10} required /></label><label className="field"><span>角色</span><select value={role} onChange={(event) => setRole(event.target.value as WorkbenchRole)}><option value="user">普通用户</option><option value="admin">管理员</option></select></label>
      {role === "user" && <fieldset className="module-selection"><legend>允许使用的模块</legend>
        {MODULE_OPTIONS.map(option => <label key={option.id}><input type="checkbox" checked={modules.includes(option.id)}
          onChange={event=>{setModules(event.target.checked ? [...modules,option.id] : modules.filter(id=>id!==option.id)); if(option.id==="official-video") setNewCostAccess("self");}} />{option.label}</label>)}
        {modules.includes("official-video") && <CostPermission value={newCostAccess} onChange={setNewCostAccess} label="新账号"/>}
        <small>未勾选时仅可登录。火山视频需另外绑定 Key。</small>
      </fieldset>}
      {error && <p className="inline-error" role="alert">{error}</p>}<footer><button type="button" className="secondary-button" onClick={() => setShowCreate(false)}>取消</button><button className="create-user-button" disabled={saving}>{saving ? "创建中" : "创建用户"}</button></footer></form></div>}
  </section>;
}

function formatDate(value?: string | null) { return value ? new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "-"; }

function formatUsageUsd(value: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 3, maximumFractionDigits: 6 }).format(value || 0);
}

function UsageTrend({ usage, official }: { usage: UsageSummary; official: boolean }) {
  if (!usage.timeSeries?.length || !usage.range) return null;
  const readValue = (point: NonNullable<UsageSummary["timeSeries"]>[number]) => official ? point.providerTokens : point.amountUsd;
  const formatValue = (value: number) => official ? `${value.toLocaleString()} tokens` : formatUsageUsd(value);
  const maximum = usage.timeSeries.reduce((max, point) => Math.max(max, readValue(point)), 0);
  return <section className="usage-trend-panel">
    <div className="usage-trend-heading">
      <h2>{official ? "火山视频 tokens 趋势" : "已对账费用趋势"}</h2>
      <span>{usage.range.from} 至 {usage.range.to}</span>
    </div>
    <div className="usage-trend-chart">
      {usage.timeSeries.map((point) => {
        const value = readValue(point);
        const percent = maximum ? Math.max(4, value / maximum * 100) : 4;
        return <div className="usage-trend-bar" key={point.key} title={`${point.label}：${formatValue(value)}，${point.taskCount} 个任务`}>
          <div className="usage-trend-value">{value > 0 ? formatValue(value) : ""}</div>
          <div className="usage-trend-fill" style={{ height: `${percent}%` }} />
          <small>{point.label}</small>
        </div>;
      })}
    </div>
  </section>;
}

function tokenNote(row: { reviewTokens?: number; unknownTokenCount?: number }) {
  const notes = [];
  if (row.reviewTokens) notes.push("待核 " + row.reviewTokens.toLocaleString() + " tokens");
  if (row.unknownTokenCount) notes.push(row.unknownTokenCount + " 条成功任务用量未知");
  return notes.length ? <small className="usage-review">{notes.join(" · ")}</small> : null;
}

function UsageAccountRow({ account, module }: { account: UsageAccountSummary; module: UsageModuleFilter }) {
  const billingLabel = module === "official-video"
    ? account.status === "deleted" ? "已删除账号" : "活跃账号"
    : account.billingFailedCount > 0
      ? `账单同步失败 ${account.billingFailedCount} 个`
      : account.billingPendingCount > 0
        ? `账单待同步 ${account.billingPendingCount} 个`
        : account.status === "deleted" ? "已删除账号" : "活跃账号";
  return <details className="usage-account-row">
    <summary>
      <span className="usage-account-name"><strong>{account.username}</strong><small className={account.status === "deleted" || account.billingFailedCount > 0 ? "deleted-account" : ""}>{billingLabel}</small>{tokenNote(account)}</span>
      <span>{account.taskCount}</span>
      <span>{account.successCount} / {account.failureCount}</span>
      <span>{account.resultCount}</span>
      <strong>{module === "official-video" ? account.providerTokens.toLocaleString() : formatUsageUsd(account.amountUsd)}</strong>
    </summary>
    <div className="usage-model-detail">
      {account.models.length === 0 ? <span className="muted">暂无任务记录</span> : account.models.map((model) => <div className="usage-model-row" key={`${model.kind}:${model.modelId}`}>
        <span><strong>{model.modelId}</strong>{tokenNote(model)}<small>{model.billingFailedCount > 0 ? `账单失败 ${model.billingFailedCount}` : model.billingPendingCount > 0 ? `账单待同步 ${model.billingPendingCount}` : model.kind === "image" ? "图片" : "视频"}</small>{model.kind === "video" && model.providerTokens > 0 && <small>{model.providerTokens.toLocaleString()} 上游 tokens</small>}</span>
        <span>{model.taskCount} 个任务</span>
        <span>{model.successCount} 成功 / {model.failureCount} 失败</span>
        <span>{model.resultCount} 个结果</span>
        <strong>{module === "official-video" ? `${model.providerTokens.toLocaleString()} tokens` : formatUsageUsd(model.amountUsd)}</strong>
      </div>)}
      {!!account.exceptions?.length && <div className="usage-token-series">
        <strong>需核对的记录</strong>
        {account.exceptions.map(item => <span key={item.taskId}>
          {formatDate(item.createdAt)} · {item.modelId} · {item.status === "done" ? "成功" : "未完成"} · {item.reason}
          {item.tokens ? " " + item.tokens.toLocaleString() + " tokens" : ""} · 任务编号 {item.taskId}
        </span>)}
      </div>}
      {account.timeSeries && <div className="usage-token-series">
        <strong>{module === "official-video" ? "火山视频用量明细" : "上游 token 用量明细"}</strong>
        {account.timeSeries.some((point) => point.taskCount > 0 || point.providerTokens > 0)
          ? account.timeSeries.map((point) => <span key={point.key}>{point.label} · {point.taskCount} 个任务 · {point.providerTokens.toLocaleString()} tokens {tokenNote(point)}</span>)
          : <small>所选日期范围没有任务或上游 token 记录</small>}
      </div>}
    </div>
  </details>;
}

function UsageManagement({ volcanoOnly = false }: { volcanoOnly?: boolean }) {
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const [rangePreset, setRangePreset] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [groupBy, setGroupBy] = useState<"day" | "week" | "month">("day");
  const [filters, setFilters] = useState<{ range?: NonNullable<UsageSummary["range"]>; module: UsageModuleFilter }>({
    module: volcanoOnly ? "official-video" : "all",
  });
  const [reload, setReload] = useState(0);
  const usageModule = usage?.module ?? filters.module;
  const official = usageModule === "official-video";

  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    async function load() {
      try {
        const next = await getUsageSummary(filters.range, filters.module);
        if (!current) return;
        setUsage(next);
        setError("");
        if (next.sync.running && !volcanoOnly) timer = window.setTimeout(() => void load(), 2000);
      } catch (cause) {
        if (current) setError(cause instanceof Error ? cause.message : "无法加载用量统计。");
      } finally {
        if (current) setLoading(false);
      }
    }
    setLoading(true);
    void load();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [filters, reload, volcanoOnly]);

  function dateValue(offsetDays = 0) {
    const date = new Date();
    date.setDate(date.getDate() + offsetDays);
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(date);
  }

  function applyRange(preset: string) {
    if (preset === "all") {
      setFrom(""); setTo("");
      setFilters((current) => ({ ...current, range: undefined }));
      return;
    }
    const end = dateValue();
    const start = preset === "today" ? end : preset === "7d" ? dateValue(-6) : preset === "month" ? `${end.slice(0, 7)}-01` : from;
    const nextTo = preset === "custom" ? to : end;
    if (!start || !nextTo) { setError("请选择开始和结束日期。"); return; }
    setFrom(start); setTo(nextTo);
    setFilters((current) => ({ ...current, range: { from: start, to: nextTo, groupBy } }));
  }

  async function forceSync() {
    setSyncing(true);
    setError("");
    try {
      await syncUsage();
      setReload((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "账单同步启动失败。");
    } finally {
      setSyncing(false);
    }
  }

  return <section className={`usage-admin${volcanoOnly ? " volcano-usage-panel" : ""}`} aria-label="账号用量统计">
    <header className="usage-admin-header">
      {volcanoOnly ? <div><h2>火山视频账号用量</h2><p>选择日期，展开账号查看按模型和时间拆分的用量。</p></div>
        : <div><h1>账号用量统计</h1><p>按账号查看任务、生成结果、WaveSpeed 已对账费用和视频模型用量。</p></div>}
      {volcanoOnly ? <button className="secondary-button" type="button" disabled={loading} onClick={() => setReload((value) => value + 1)}><RefreshCw size={17} className={loading ? "spin" : ""} />刷新用量</button>
        : <button className="secondary-button" type="button" onClick={() => void forceSync()} disabled={syncing || usage?.sync.running}><RefreshCw size={17} className={syncing || usage?.sync.running ? "spin" : ""} />{syncing || usage?.sync.running ? "同步中" : "刷新 WaveSpeed 账单"}</button>}
    </header>
    {error && <p className="inline-error">{error}</p>}
    {loading && !usage ? <div className="user-loading"><Loader2 className="spin" size={20} />正在加载用量统计</div> : usage ? <>
      <section className="usage-filter-panel">
        <div className="usage-filter-presets" role="tablist" aria-label="时间范围">
          {[['all', '累计'], ['today', '今天'], ['7d', '近 7 天'], ['month', '本月'], ['custom', '自定义']].map(([value, label]) => <button key={value} className={rangePreset === value ? "active" : ""} type="button" onClick={() => { setRangePreset(value); if (value !== "custom") applyRange(value); }}>{label}</button>)}
        </div>
        {!volcanoOnly && <label className="usage-date-field"><span>统计模块</span><select aria-label="统计模块" value={filters.module} onChange={(event) => {
          const module = event.target.value as UsageModuleFilter;
          setFilters((current) => ({ ...current, module }));
        }}><option value="all">全部模块</option><option value="official-video">火山视频</option></select></label>}
        <label className="usage-date-field"><span>开始日期</span><input type="date" value={from} onChange={(event) => { setRangePreset("custom"); setFrom(event.target.value); }} /></label>
        <label className="usage-date-field"><span>结束日期</span><input type="date" value={to} onChange={(event) => { setRangePreset("custom"); setTo(event.target.value); }} /></label>
        <label className="usage-date-field"><span>统计粒度</span><select value={groupBy} onChange={(event) => setGroupBy(event.target.value as typeof groupBy)}><option value="day">按日</option><option value="week">按周</option><option value="month">按月</option></select></label>
        <button className="primary usage-apply-button" type="button" onClick={() => applyRange("custom")}>应用筛选</button>
      </section>
      <UsageTrend usage={usage} official={official} />
      <section className={`usage-summary-grid${official ? " usage-summary-video" : ""}`}>
        {official ? <div><span>成功任务已知 tokens</span><strong>{usage.totals.providerTokens.toLocaleString()}</strong></div>
          : <div><span>WaveSpeed 已对账费用</span><strong>{formatUsageUsd(usage.totals.amountUsd)}</strong><small>火山视频用量：{(usage.totals.providerTokens || 0).toLocaleString()} tokens</small></div>}
        <div><span>{usage.range ? "区间任务数" : "累计任务数"}</span><strong>{usage.totals.taskCount}</strong><small>{official ? `${usage.totals.successCount} 成功 · ${usage.totals.failureCount} 失败` : `${usage.totals.imageTaskCount} 图片 · ${usage.totals.videoTaskCount} 视频`}</small></div>
        <div><span>使用账号</span><strong>{usage.accounts.filter((account) => account.taskCount > 0).length}</strong><small>共 {usage.accounts.length} 个账号</small></div>
        {!official && <div><span>待同步账单</span><strong>{usage.pendingSyncCount}</strong><small>{usage.lastSyncedAt ? `上次同步：${formatDate(usage.lastSyncedAt)}` : "尚未同步"}</small></div>}
      </section>
      {tokenNote(usage.totals)}
      {!official && usage.totals.billingFailedCount > 0 && <p role="status" className="usage-review">有 {usage.totals.billingFailedCount} 条账单未核实。已对账费用未包含缺失的金额，请用「刷新 WaveSpeed 账单」重查。</p>}
      <section className="usage-table-wrap">
        <div className="usage-table-head"><span>账号</span><span>任务数</span><span>成功 / 失败</span><span>结果数</span><span>{usageModule === "official-video" ? "上游 tokens" : "WaveSpeed 费用"}</span></div>
        <div className="usage-account-list">{usage.accounts.length === 0 ? <div className="user-loading">暂无账号记录</div> : usage.accounts.map((account) => <UsageAccountRow account={account} module={usageModule} key={`${account.accountId}:${account.username}`} />)}</div>
      </section>
      <p className="usage-footnote">{(!official || !usage.volcanoBillingFrom) && <>统计从 {formatDate(usage.trackingStartedAt)} 开始。</>}
        {usage.volcanoBillingFrom && <>火山视频从 {usage.volcanoBillingFrom} 起算。</>}按北京时间汇总。火山视频按工作台账号记录成功任务已知的 token 用量，待核和未知用量不计入合计。{!official && "美元金额仅包括 WaveSpeed Billing 已匹配的扣费记录。"}</p>
    </> : null}
  </section>;
}

export default function AuthenticatedApp() {
  const [user, setUser] = useState<WorkbenchUser | null>(null);
  const [ready, setReady] = useState(false);
  const [help, setHelp] = useState<"guide" | "feedback" | null>(null);
  const helpDialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (help) helpDialog.current?.showModal(); }, [help]);
  const [view, setView] = useState<View>("workbench");
  const [notice,setNotice]=useState("");
  useLayoutEffect(()=>user ? bindAccount(user.accountId) : undefined,[user?.accountId]);
  useEffect(() => {
    let live=true;
    void getCurrentUser().then(fresh=>{if (live) setUser(fresh);})
      .catch(()=>{if (live) setUser(null);}).finally(()=>{if (live) setReady(true);});
    return ()=>{live=false;};
  }, []);
  useEffect(()=>{
    if (!user) return;
    const current=user;
    let live=true;
    const clearStaleTab=()=>{
      if (!live) return;
      live=false;
      setUser(null);
      setView("workbench");
      setHelp(null);
      setNotice("登录账号已切换或会话已失效。此页已清空，请确认账号后重新登录。");
    };
    const check=async()=>{
      try {
        const fresh=await getCurrentUser();
        if (!live) return;
        if (!fresh || fresh.accountId!==current.accountId) return clearStaleTab();
        if (fresh.volcanoCostAccess!==current.volcanoCostAccess || fresh.role!==current.role ||
            fresh.modules?.join()!==current.modules?.join()) {
          setUser(fresh);
          setView(v=>!canSeeCosts(fresh) && (v==="costs" || v==="personal") ? "workbench" : v);
        }
      } catch { /* Network failures do not establish a change of identity. */ }
    };
    const visible=()=>{if (!document.hidden) void check();};
    const changed=(event:StorageEvent)=>{if (event.key===sessionChangedKey) void check();};
    const invalid=(event:Event)=>{if ((event as CustomEvent).detail===current.accountId) clearStaleTab();};
    const timer=window.setInterval(visible,60_000);
    window.addEventListener(sessionInvalidEvent,invalid);
    window.addEventListener("storage",changed);
    window.addEventListener("focus",visible);
    window.addEventListener("pageshow",visible);
    document.addEventListener("visibilitychange",visible);
    return ()=>{
      live=false;
      clearInterval(timer);
      window.removeEventListener(sessionInvalidEvent,invalid);
      window.removeEventListener("storage",changed);
      window.removeEventListener("focus",visible);
      window.removeEventListener("pageshow",visible);
      document.removeEventListener("visibilitychange",visible);
    };
  },[user]);
  if (!ready) return <main className="boot-screen"><Loader2 className="spin" size={26} /></main>;
  if (!user) return <LoginScreen notice={notice} onSignedIn={fresh=>{
    setNotice("");setUser(fresh);notifySessionChange();
  }} />;
  async function logout() {
    if (!await signOut()) return;
    setUser(null); setView("workbench"); setHelp(null); notifySessionChange();
  }
  const showCosts=(view==="costs" || view==="personal") && canSeeCosts(user);
  return <div className="protected-shell"><aside className="app-sidebar"><div className="brand"><span className="brand-mark"><Image size={22} /></span><span>image ai -- ice</span></div><nav><button className={view === "workbench" ? "active" : ""} onClick={() => setView("workbench")}><Image size={19} />工作台</button>
      {canSeeCosts(user) && <button className={showCosts ? "active" : ""} onClick={()=>setView("costs")}><Wallet size={19}/>火山费用</button>}
      {user.role === "admin" && <div className="sidebar-admin-group"><span>管理员</span><button className={view === "users" ? "active" : ""} onClick={() => setView("users")}><Users size={19} />用户管理</button><button className={view === "usage" ? "active" : ""} onClick={() => setView("usage")}><BarChart3 size={19} />用量统计</button></div>}</nav><div className="sidebar-footer-links"><button type="button" onClick={() => setHelp("guide")}>帮助中心</button><button type="button" onClick={() => setHelp("feedback")}>反馈建议</button></div><div className="sidebar-account"><span><span className="account-avatar">{user.username[0]?.toUpperCase()}</span><span><strong>{user.username}</strong><small>{user.role === "admin" ? "管理员" : "普通用户"}</small></span></span><button title="退出登录" onClick={() => void logout()}><LogOut size={18} /></button></div></aside><main className="protected-content">{view === "users" && user.role === "admin" ? <UserManagement currentUser={user} /> : view === "usage" && user.role === "admin" ? <UsageManagement /> : <>
      {showCosts && <VolcanoCosts key={user.accountId+user.volcanoCostAccess+view} user={user} personal={view==="personal"}/>}
      <div hidden={!!showCosts}><App user={user} onShowCosts={canSeeCosts(user)?()=>setView("personal"):undefined} onGuide={()=>setHelp("guide")} onManageKeys={user.role === "admin" ? ()=>setView("users") : undefined} volcanoUsage={user.role === "admin" ? <UsageManagement volcanoOnly /> : undefined} /></div></>}</main>
    {help && <dialog className="user-dialog help-dialog" aria-labelledby="help-title" ref={helpDialog} onClose={()=>setHelp(null)}>
      <header><h2 id="help-title">{help === "guide" ? "工作台使用指南" : "反馈建议"}</h2>
        <button className="icon-button" aria-label="关闭" onClick={()=>helpDialog.current?.close()}><X size={18} /></button></header>
      {help === "guide" ? <>
        <p>顶部只显示已开通的模块。需要调整权限或绑定火山视频 Key，请联系管理员。</p>
        <p>图片与视频创作可先准备多个任务，确认参考素材与参数后再提交。火山视频可输入 @ 选择素材。</p>
        <p>商品套图可编辑和保存提示词版本。视频再生需依次确认脚本和分镜，之后再生成视频。</p>
        <p>提交超时时先核对任务状态。请及时下载成片，火山视频结果保留 30 天。</p>
      </> : <>
        <p>复制下方信息，补充出错的模块和操作步骤后发给管理员。请勿附上密码或 API Key。</p>
        <textarea aria-label="反馈内容" rows={6} onFocus={e=>e.currentTarget.select()} defaultValue={["账号 "+user.username, "时间 "+new Date().toLocaleString("zh-CN"), "模块及任务编号 ", "操作步骤 ", "遇到的问题 "].join("\n")} />
      </>}
    </dialog>}
  </div>;
}
