import { useEffect, useRef, useState } from "react";
import { accountFetch } from "./lib/accountFetch";
import { ArrowUpRight, ChevronRight, Download, Pencil, RefreshCw, Wallet } from "lucide-react";
import type { VolcanoCostAccess, WorkbenchUser } from "./authApi";

type Scope = "self" | "team";
type Metric = {
  tokens:number; rawMicroCny:number; microCny:number; success:number;
  review:number; unknown:number; unpriced:number; legacy:number;
};
type Periods = { today:Metric; yesterday:Metric; month:Metric; selected:Metric };
type Account = Periods & {
  accountId:string; username:string; deleted:boolean; remark?:string;
  days:(Metric & {date:string})[]; models:(Metric & {model:string})[];
};
type Report = {
  date:string; selectedMonth:string; scope:Scope; generatedAt:string; billingFrom?:string;
  totals:Periods; accounts:Account[]; deductionsConfigured?:boolean; payBps:number;
};
type Deduction = {
  month:string; model:string; endTime:string; unmatched:number;
  accounts:{accountId:string;count:number;points:number;tokens:number}[];
};

const endpoint="/workbench/volcano-video/costs";
const number=(n:number)=>n.toLocaleString("zh-CN");
const incomplete=(m:Metric)=>m.unknown + m.unpriced + m.review > 0;
export function formatVideoCost(microCny:number) {
  if (microCny>0 && microCny<10_000) return "< ¥0.01";
  return "¥"+(microCny/1e6).toLocaleString("zh-CN",{minimumFractionDigits:2,maximumFractionDigits:2});
}
function amount(m:Metric) {
  return m.microCny===0 && incomplete(m) ? "待核" : formatVideoCost(m.microCny);
}
function note(m:Metric) {
  return [m.review && m.review+" 笔待核",m.unknown && m.unknown+" 笔用量未知",m.unpriced && m.unpriced+" 笔未定价",
    m.legacy && m.legacy+" 笔历史任务按移动云参考价折算"].filter(Boolean).join("，");
}
function filteredTotal(rows:Account[],payBps:number) {
  const sum:Metric={tokens:0,rawMicroCny:0,microCny:0,success:0,unknown:0,review:0,legacy:0,unpriced:0};
  for (const row of rows) {
    for (const key of Object.keys(sum) as (keyof Metric)[]) if (key!=="microCny") sum[key]+=row.selected[key];
  }
  sum.microCny=sum.rawMicroCny*payBps/10000;
  return sum;
}
export function canSeeCosts(user:WorkbenchUser) {
  return user.role==="admin" || (user.modules?.includes("official-video") && user.volcanoCostAccess!=="none");
}
export function CostPermission({value,label,disabled,onChange}:{
  value:VolcanoCostAccess; label:string; disabled?:boolean; onChange:(access:VolcanoCostAccess)=>void;
}) {
  return <label className="cost-permission">火山费用
    <select aria-label={label+" 火山费用权限"} disabled={disabled} value={value} onChange={e=>onChange(e.target.value as VolcanoCostAccess)}>
      <option value="none">不显示</option><option value="self">仅本人</option><option value="team">全团队</option>
    </select>
  </label>;
}

export function useCosts(actor:string,scope:Scope,month="",revision="") {
  const [tick,setTick]=useState(0);
  const [state,setState]=useState<{key:string;report?:Report;error?:string}>({key:""});
  // Refresh in place so editing a name doesn't jump to the top or collapse the breakdown.
  const key=[actor,scope,month,revision].join("|");
  const refresh=()=>setTick(n=>n+1);
  useEffect(()=>{
    let active=true;
    let controller:AbortController;
    async function read() {
      controller?.abort();
      const current=controller=new AbortController();
      const query=new URLSearchParams({scope});
      if (month) query.set("month",month);
      try {
        const response=await accountFetch(endpoint+"?"+query,{signal:current.signal,cache:"no-store",headers:{"X-Workbench-Account":actor}});
        const data=await response.json();
        if (!response.ok || data.report?.scope!==scope) throw new Error(data.message || "费用数据不可用。");
        if (active && !current.signal.aborted) setState({key,report:data.report});
      } catch (err) {
        if (active && !current.signal.aborted) setState({key,error:err instanceof Error ? err.message : "费用加载失败。"});
      }
    }
    const visible=()=>{if (!document.hidden) void read();};
    void read();
    const timer=window.setInterval(visible,60_000);
    document.addEventListener("visibilitychange",visible);
    return ()=>{active=false; controller?.abort(); clearInterval(timer); document.removeEventListener("visibilitychange",visible);};
  },[actor,scope,month,key,tick]);
  return {...(state.key===key ? state : {}),refresh};
}

const columns = [["today","今日消耗"],["yesterday","昨日消耗"],["month","本月消耗"]] as const;
export function AccountFigures({row}:{row:Periods}) {
  return <div className="cost-figures">
    {columns.map(([key,label])=><div key={key}><span>{label}</span><b>{number(row[key].tokens)} <small>tokens</small></b></div>)}
    <div><span>本月预估费用</span><b>{amount(row.month)}{incomplete(row.month) && row.month.microCny>0 ? "*" : ""}</b></div>
  </div>;
}

export function PersonalCosts({actor,revision,open}:{actor:string; revision:string; open:()=>void}) {
  const {report,error,refresh}=useCosts(actor,"self","",revision);
  if (!report) return <div className="cost-preview">{error ? <button type="button" onClick={refresh}>{error} 重新加载</button> : "正在读取个人用量…"}</div>;
  return <section className="cost-preview" aria-label="我的火山费用">
    <strong><Wallet size={17}/>我的用量</strong>
    <AccountFigures row={report.totals}/>
    <button type="button" onClick={open}>费用明细 <ArrowUpRight size={15}/></button>
    {note(report.totals.month) && <small>* {note(report.totals.month)}。仅汇总已知用量和可估算金额。</small>}
  </section>;
}

function exportDaily(rows:Account[], month:string, payBps:number) {
  const lines=[["日期（北京时间）","工作台账号","成功任务","已知 tokens","预估费用（元）","说明","原价金额（元）","折算系数"]];
  for (const account of rows) for (const d of account.days) {
    const pending=!d.rawMicroCny && incomplete(d);
    lines.push([d.date,account.username+(account.deleted?"（已删除）":""),String(d.success),String(d.tokens),
      pending ? "" : (d.microCny/1e6).toFixed(10),note(d),
      pending ? "" : (d.rawMicroCny/1e6).toFixed(6),String(payBps/10000)]);
  }
  const quote=(s:string)=>'"'+(/^[=+@-]/.test(s)?"'":"")+s.replace(/"/g,'""')+'"';
  const blob=new Blob(["\ufeff"+lines.map(row=>row.map(quote).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"});
  const anchor=document.createElement("a");
  anchor.href=URL.createObjectURL(blob);
  anchor.download="火山费用-"+month+".csv";
  anchor.click();
  setTimeout(()=>URL.revokeObjectURL(anchor.href),1000);
}

function Breakdown({row,month}:{row:Account;month:string}) {
  const max=Math.max(1,...row.days.map(d=>d.tokens));
  return <div className="cost-detail">
    <div><h3>{month} 每日明细</h3>
      {row.days.length===0 ? <p>当月暂无成功或待核任务。</p> :
        <table><thead><tr><th>日期</th><th>成功</th><th>用量（tokens）</th><th>预估费用</th></tr></thead>
          <tbody>{row.days.map(d=><tr key={d.date}><td>{d.date.slice(5)}</td><td>{d.success}</td>
            <td><div className="cost-bar"><i style={{width:(100*d.tokens/max)+"%"}}/><span>{number(d.tokens)}</span></div></td>
            <td>{amount(d)}{incomplete(d) && d.microCny>0?"*":""}</td></tr>)}</tbody></table>}
    </div>
    <div><h3>模型明细</h3>{row.models.map(m=><div className="cost-model" key={m.model}>
      <strong>{m.model.replace("doubao-seedance-","Seedance ")}</strong><b>{amount(m)}</b>
      <span>{m.success} 笔成功 · {number(m.tokens)} tokens</span>
      {note(m) && <small>{note(m)}</small>}
    </div>)}{!row.models.length && <p>暂无模型用量</p>}</div>
  </div>;
}

function RemarkDialog({row,actor,month,close,saved}:{
  row:Account; actor:string; month:string; close:()=>void; saved:()=>void;
}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const [value,setValue]=useState(row.remark ?? "");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  useEffect(()=>{
    dialog.current?.showModal();
    input.current?.select();
  },[]);

  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response=await accountFetch(endpoint+"/remarks",{
        method:"PATCH", headers:{"Content-Type":"application/json","X-Workbench-Account":actor},
        body:JSON.stringify({accountId:row.accountId,month,remark:value.trim()}),
      });
      const result=await response.json();
      if (!response.ok || result.accountId!==row.accountId) {
        setError(result.message || "未能保存备注，请重试。");
        return;
      }
      saved();
      dialog.current?.close();
    } catch {
      setError("未能确认保存结果，请检查网络后重试。");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="user-dialog cost-remark-dialog" aria-labelledby="cost-remark-heading"
    onCancel={event=>{if(busy) event.preventDefault();}} onClose={close}>
    <form onSubmit={event=>{event.preventDefault();void save();}}>
      <h2 id="cost-remark-heading">{row.remark?"编辑备注":"添加备注"}</h2>
      <p>工作台账号 <strong>{row.username}{row.deleted && "（已删除）"}</strong></p>
      <label>账号备注
        <input ref={input} maxLength={32} value={value} disabled={busy} placeholder="输入中文姓名或备注"
          aria-describedby="cost-remark-help" onChange={event=>setValue(event.target.value)} />
      </label>
      <p id="cost-remark-help">仅你可见，最多 32 个字符。{row.remark && "留空保存可清除备注。"}</p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" disabled={busy} onClick={()=>dialog.current?.close()}>取消</button>
        <button type="submit" disabled={busy || value.trim()===(row.remark ?? "")}>{busy?"保存中…":"保存"}</button>
      </footer>
    </form>
  </dialog>;
}

function CostRow({row,month,edit}:{row:Account;month:string;edit:()=>void}) {
  const [open,setOpen]=useState(false);
  return <div className="cost-row">
    <div className="cost-grid">
      <div className="cost-identity">
        <button className="cost-expand" type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>
          <ChevronRight size={15}/>{row.username}{row.deleted && "（已删除）"}
        </button>
        <button className="cost-remark" type="button" aria-haspopup="dialog" onClick={edit}
          aria-label={row.remark?"编辑 "+row.username+" 的备注":"给 "+row.username+" 添加备注"}>
          <Pencil size={13}/>{row.remark || "添加备注"}
        </button>
      </div>
      {[row.today,row.yesterday,row.selected].map((m,i)=><span key={i}><em>{i===2?month:columns[i][1]}</em>
        {number(m.tokens)}{i<2 && <small>{amount(m)}</small>}</span>)}
      <b><em>预估费用</em>{amount(row.selected)}{incomplete(row.selected) && row.selected.microCny>0?"*":""}</b>
    </div>
    {open && <Breakdown row={row} month={month}/>}
  </div>;
}

function Reconciliation({report,actor}:{report:Report;actor:string}) {
  const [model,setModel]=useState("2.0");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [result,setResult]=useState<Deduction>();
  const check=async()=>{
    setBusy(true); setError(""); setResult(undefined);
    try {
      const response=await accountFetch(endpoint+"/reconcile",{method:"POST",
        headers:{"Content-Type":"application/json","X-Workbench-Account":actor},
        body:JSON.stringify({month:report.selectedMonth,model})});
      const data=await response.json();
      if (!response.ok || !data.result) throw new Error(data.message || "未能读取资源包扣减明细。");
      setResult(data.result);
    } catch(e) {setError(e instanceof Error?e.message:"查询失败");}
    finally {setBusy(false);}
  };
  return <details className="cost-check"><summary>移动云资源包核对 · {report.deductionsConfigured?"按扣减时间查询":"未配置 OpenAPI"}</summary>
    {!report.deductionsConfigured ? <p>服务器尚未配置移动云 OpenAPI 访问凭据。当前展示工作台任务用量和预估费用。</p> : <>
      <p>按扣减月份和上游任务编号匹配。资源点不等于人民币，不含按量付费，可能延迟 30 分钟。</p>
      <select aria-label="核对模型" disabled={busy} value={model} onChange={e=>{setModel(e.target.value);setResult(undefined);setError("");}}>
        {["2.0","2.5","2.5-Flash"].map(v=><option key={v} value={v}>Seedance {v}</option>)}</select>
      <button type="button" disabled={busy} onClick={check}>{busy?"正在查询…":"核对 "+report.selectedMonth+" 资源包"}</button>
      {error && <p role="alert">{error}</p>}
      {result && <><p>截至 {result.endTime}，匹配 {result.accounts.reduce((n,a)=>n+a.count,0)} 条，另有 {result.unmatched} 条未归属。</p>
        {result.accounts.map(a=><p key={a.accountId}>{report.accounts.find(r=>r.accountId===a.accountId)?.username || "历史账号"} · {number(a.tokens)} tokens · {number(a.points)} 资源点</p>)}</>}
    </>}
  </details>;
}

export function VolcanoCosts({user,personal=false}:{user:WorkbenchUser;personal?:boolean}) {
  const canViewTeam=user.role==="admin" || user.volcanoCostAccess==="team";
  const [scope,setScope]=useState<Scope>(canViewTeam && !personal?"team":"self");
  const [month,setMonth]=useState("");
  const [search,setSearch]=useState("");
  const [editing,setEditing]=useState<Account|null>(null);
  const {report,error,refresh}=useCosts(user.accountId,scope,month);
  const query=search.toLowerCase().trim();
  const rows=report?.accounts.filter(a=>scope==="self" || a.username.toLowerCase().includes(query) || a.remark?.toLowerCase().includes(query)) || [];
  const current=report?.date.slice(0,7);
  const total=filteredTotal(rows,report?.payBps ?? 10000);
  return <section className="cost-page" aria-label="火山费用">
    <header><div><h1>火山费用</h1>
      <p>{scope==="team"?"团队用量":user.username+" 的用量"}按任务提交时间统计，使用北京时间。
        {report?.billingFrom && <>从 {report.billingFrom} 起算，此前的测试任务不计入用量和费用。</>}</p></div>
      <div className="cost-tools">
        {canViewTeam && <div className="cost-toggle">{(["self","team"] as const).map(v=>
          <button type="button" key={v} aria-pressed={scope===v} onClick={()=>{setScope(v); setSearch("");}}>{v==="self"?"我的费用":"团队费用"}</button>)}</div>}
        <button type="button" onClick={refresh}><RefreshCw size={15}/>刷新</button>
      </div>
    </header>
    {error && <p role="alert">{error}</p>}
    {!report && !error && <p role="status">正在读取用量…</p>}
    {report && <>
      <div className="cost-summary">
        {columns.map(([key,label])=><div key={key}><span>{label}</span><strong>{number(report.totals[key].tokens)} <small>tokens</small></strong>
          <small>{report.totals[key].success} 笔成功{key!=="month" && " · 预估 "+amount(report.totals[key])}</small>
          {incomplete(report.totals[key]) && <small>{note(report.totals[key])}</small>}
        </div>)}
        <div><span>本月预估费用</span><strong>{amount(report.totals.month)}</strong>
          <small>{report.payBps<10000 && report.totals.month.rawMicroCny>0
            ? <>原价 {formatVideoCost(report.totals.month.rawMicroCny)} × {report.payBps/10000}</>
            : <>{current} · {scope==="team"?report.accounts.length+" 个账号":"仅本人"}</>}</small></div>
      </div>
      <section className="cost-sheet">
        <header><h2>{scope==="team"?"账号明细":"我的明细"}</h2>
          <div className="cost-tools">
            {scope==="team" && <input type="search" aria-label="搜索账号或备注" placeholder="搜索账号或备注" value={search} onChange={e=>setSearch(e.target.value)}/>}
            <input type="month" aria-label="明细月份" min="2000-01" max={current} value={month || current}
              onChange={e=>{if(e.target.validity.valid) setMonth(e.target.value);}}/>
            {month && month!==current && <button type="button" onClick={()=>setMonth("")}>回到本月</button>}
            <button type="button" disabled={!rows.some(a=>a.days.length)} onClick={()=>exportDaily(rows,report.selectedMonth,report.payBps)}><Download size={15}/>导出 CSV</button>
          </div>
        </header>
        {scope==="team" ? <>
          <div className="cost-grid cost-labels"><span>账号 · 用量单位为 tokens</span><span>今日消耗</span><span>昨日消耗</span><span>{report.selectedMonth===current?"本月消耗":report.selectedMonth+" 用量"}</span><span>所选月预估费用</span></div>
          {rows.map(a=><CostRow key={a.accountId} row={a} month={report.selectedMonth} edit={()=>setEditing(a)}/>)}
          {editing && <RemarkDialog row={editing} actor={user.accountId} month={report.selectedMonth}
            close={()=>setEditing(null)} saved={refresh}/>}
          {rows.length===0 && <p>没有匹配的账号。</p>}
        </> : rows.map(a=><Breakdown key={a.accountId} row={a} month={report.selectedMonth}/>)}
        <footer><strong>{report.selectedMonth} {search && scope==="team"?"筛选":"合计"}</strong>
          <span>{number(total.tokens)} tokens</span><b>预估 {amount(total)}</b></footer>
      </section>
      <div className="cost-notes">
        {note(total) && <p>* {note(total)}。待核和未知用量不计入合计，未定价的任务只计用量。</p>}
        <p>预估费用 = 原价金额 × {report.payBps/10000}。原价按 API 返回的计费用量和移动云对应档位单价计算，汇总后显示到分。只上传图片按无视频输入计价。</p>
        <p>上游生成成功即计入，恢复保存不会重复计费。预估不扣减资源包，实付以移动云账单为准。</p>
        <p>仅含工作台内任务。多人使用同一把 Key 时，分别计入各自账号。更新于 {new Date(report.generatedAt).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai"})}。</p>
      </div>
      {user.role==="admin" && scope==="team" && <Reconciliation key={report.selectedMonth} report={report} actor={user.accountId}/>}
    </>}
  </section>;
}
