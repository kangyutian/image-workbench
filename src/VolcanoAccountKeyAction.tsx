import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { KeyRound, X } from "lucide-react";
import type { WorkbenchUser } from "./authApi";
import { accountFetchJson } from "./lib/accountFetch";

type Mode = "new" | "reuse" | "verify" | "unbind";
const label = (user: WorkbenchUser) => user.volcanoAccountKeyProvider === "ark" ? "火山方舟" : "移动云 MoMA";

export function VolcanoAccountKeyAction({ user, users, refresh }: {
  user: WorkbenchUser; users: WorkbenchUser[]; refresh: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<Mode>("new");
  const [apiKey, setApiKey] = useState("");
  const [provider, setProvider] = useState(user.volcanoAccountKeyProvider || "cme");
  const [bindingId, setBindingId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const configured = user.volcanoAccountKeyConfigured;
  const group = users.filter(item => item.volcanoBindingId && item.volcanoBindingId === user.volcanoBindingId);
  const choices = new Map(users.filter(item => item.volcanoBindingId && item.volcanoBindingId !== user.volcanoBindingId)
    .map(item => [item.volcanoBindingId!, item]));
  const names = (id: string) => users.filter(item => item.volcanoBindingId === id).map(item => item.username).join("、");

  useEffect(() => { if (editing) dialog.current?.showModal(); }, [editing]);
  function close() {
    dialog.current?.close();
    setApiKey("");
    setBindingId("");
    setError("");
    setEditing(false);
  }

  async function acknowledge(id:string) {
    if (saving || !window.confirm("请先核对上游记录与账单。确认该任务已人工核对并结束自动恢复？此操作不会重新提交或修改费用。")) return;
    setSaving(true);
    try {
      const { response, body } = await accountFetchJson("/admin/users/"+encodeURIComponent(user.accountId)+"/volcano-submissions/"+encodeURIComponent(id)+"/review",{method:"POST"});
      if (!response.ok) throw new Error(body.message);
      close();
      await refresh();
    } catch { setError("核对状态保存失败，请刷新后重试。"); }
    finally { setSaving(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    const action = mode === "new" ? { provider, apiKey: apiKey.trim() } : mode === "reuse" ? { bindingId } :
      mode === "verify" ? { verify: true } : { unbind: true };
    try {
      const { response, body: result } = await accountFetchJson("/admin/users/" + encodeURIComponent(user.username) + "/volcano-api-key", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...action, accountId: user.accountId, expectedBindingId: user.volcanoBindingId ?? null }),
      });
      if (!response.ok) throw new Error(result.message || "操作未完成，请重试。");
      close();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "连接失败，请刷新列表核对绑定状态。");
    } finally { setSaving(false); }
  }

  return <>
    <div className="video-binding">
      <button type="button" className="volcano-account-key-button" onClick={() => {
        setProvider(user.volcanoAccountKeyProvider || "cme");
        setMode(configured ? "verify" : "new");
        setEditing(true);
      }} aria-label={(configured ? "管理视频 Key " : "绑定视频 Key ") + user.username}>
        <KeyRound size={15} />{configured ? "管理 Key" : "绑定 Key"}
      </button>
      {configured && <small title={names(user.volcanoBindingId!)}>{label(user)} · {group.length} 人</small>}
      {configured && <small>{user.volcanoKeyVerifiedAt ? "已验证 " + new Date(user.volcanoKeyVerifiedAt).toLocaleDateString("zh-CN") : "尚未验证"}</small>}
    </div>
    {editing && createPortal(<dialog ref={dialog} className="user-dialog volcano-account-key-dialog" aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); if (!saving) close(); }}>
      <form onSubmit={submit}>
        <header><div><h2 id={titleId}>火山视频 Key · {user.username}</h2>
          <p>{configured ? label(user) + " · 已绑定 " + names(user.volcanoBindingId!) : "该账号尚未绑定 Key"}</p>
        </div><button type="button" className="icon-button" aria-label="关闭" disabled={saving} onClick={close}><X size={18} /></button></header>
        {!!user.volcanoPendingChecks?.length && <details>
          <summary>待人工核对的提交（{user.volcanoPendingChecks.length}）</summary>
          {user.volcanoPendingChecks.map(task=><p key={task.id}>
            {new Date(task.createdAt).toLocaleString("zh-CN")} · {task.id}{" "}
            <button type="button" className="secondary" disabled={saving} onClick={()=>void acknowledge(task.id)}>标记已核对</button>
          </p>)}
        </details>}
        <label className="field"><span>操作</span>
          <select disabled={saving} value={mode} onChange={e => { setMode(e.target.value as Mode); setApiKey(""); setError(""); }}>
            {configured && <option value="verify">验证当前 Key</option>}
            <option value="new">{configured ? "更换 Key" : "填写新 Key"}</option>
            <option value="reuse" disabled={!choices.size}>绑定已有 Key</option>
            {configured && <option value="unbind">解除绑定</option>}
          </select>
        </label>
        {mode === "new" && <>
          <label className="field"><span>视频渠道</span><select value={provider} disabled={saving} onChange={e => setProvider(e.target.value as "cme" | "ark")}>
            <option value="cme">移动云 MoMA</option><option value="ark">火山方舟</option>
          </select></label>
          <label className="field"><span>API Key</span><input required type="password" autoComplete="new-password" spellCheck={false} minLength={16} maxLength={512} value={apiKey} onChange={e => setApiKey(e.target.value)} disabled={saving} /></label>
        </>}
        {mode === "reuse" && <label className="field"><span>选择已绑定的渠道和账号</span>
          <select required value={bindingId} disabled={saving} onChange={e => setBindingId(e.target.value)}>
            <option value="">请选择</option>
            {Array.from(choices).map(([id,item]) => <option key={id} value={id}>{label(item)} · {names(id)}</option>)}
          </select>
        </label>}
        <p>{mode === "unbind" ? "解除后此账号无法提交新视频。其他账号和历史用量保持不变。" :
          "只读校验渠道，不生成视频。多人绑定同一把 Key 时，用量仍按各自的工作台账号统计。"}</p>
        {!user.modules?.includes("official-video") && <p>该账号尚未开通火山视频，请另行配置模块权限。</p>}
        {user.volcanoKeyVerifiedAt && <small>上次验证通过于 {new Date(user.volcanoKeyVerifiedAt).toLocaleString("zh-CN")}</small>}
        {error && <p role="alert" className="inline-error">{error}</p>}
        <footer><button type="button" className="secondary-button" disabled={saving} onClick={close}>取消</button>
          <button className="create-user-button" disabled={saving}>{saving ? "处理中…" : mode === "verify" ? "验证当前 Key" : mode === "unbind" ? "确认解除绑定" : "验证并绑定"}</button>
        </footer>
      </form>
    </dialog>,document.body)}
  </>;
}
