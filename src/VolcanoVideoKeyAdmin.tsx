import { useEffect, useState } from "react";
import { KeyRound, Loader2, RefreshCw } from "lucide-react";
import { loadVolcanoVideoKeys, saveVolcanoVideoKey, type VolcanoVideoKeyAssignments } from "./lib/volcanoVideoApi";

const keyStatus = { ready: "已配置", missing: "待配置", duplicate: "密钥重复" };

export function VolcanoVideoKeyAdmin({ onChange }: { onChange: () => void }) {
  const [assignments, setAssignments] = useState<VolcanoVideoKeyAssignments | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function refresh() {
    setBusy("refresh");
    setError("");
    setMessage("");
    try {
      setAssignments(await loadVolcanoVideoKeys());
      setDrafts({});
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法加载密钥分配。");
    } finally {
      setBusy("");
    }
  }

  useEffect(() => { void refresh(); }, []);

  async function save(id: string) {
    setBusy(id);
    setError("");
    setMessage("");
    try {
      setAssignments(await saveVolcanoVideoKey(id, drafts[id] || null));
      setDrafts((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      setMessage(`Key ${id} 的账号绑定已保存。`);
      onChange();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法保存密钥分配。");
    } finally {
      setBusy("");
    }
  }

  return <section className="panel volcano-key-panel" aria-label="火山视频密钥分配">
    <header className="volcano-section-heading">
      <div>
        <h2>密钥分配</h2>
        <p>从现有工作台账号中选择。绑定后，该账号即可访问火山视频模块。</p>
      </div>
      <button className="secondary" type="button" disabled={Boolean(busy)} onClick={() => void refresh()}>
        <RefreshCw size={16} className={busy === "refresh" ? "spin" : ""} />刷新状态
      </button>
    </header>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {message && <p className="volcano-key-message" role="status">{message}</p>}
    {!assignments && busy && <div className="volcano-video-empty"><Loader2 className="spin" size={19} />正在加载</div>}
    {assignments && <ul className="volcano-key-list">
      {assignments.slots.map((slot) => {
        const current = slot.accountId || "";
        const selected = drafts[slot.id] ?? current;
        const username = assignments.accounts.find((account) => account.accountId === current)?.username;
        return <li className="volcano-key-row" key={slot.id}>
          <div className="volcano-key-title">
            <KeyRound size={18} aria-hidden="true" />
            <div><strong>Key {slot.id}</strong><small>{username ? `当前绑定 ${username}` : "未绑定账号"}</small></div>
          </div>
          <span className={`volcano-key-status volcano-key-${slot.status}`}>{keyStatus[slot.status]}</span>
          <div className="field">
            <select aria-label={`Key ${slot.id} 登录账号`} value={selected} disabled={Boolean(busy)}
              onChange={(event) => setDrafts({ ...drafts, [slot.id]: event.target.value })}>
              <option value="">未绑定</option>
              {assignments.accounts.map((account) => <option key={account.accountId} value={account.accountId}
                disabled={assignments.slots.some((other) => other.id !== slot.id && other.accountId === account.accountId)}>
                {account.username}
              </option>)}
            </select>
          </div>
          <button className="secondary" type="button" disabled={Boolean(busy) || selected === current} onClick={() => void save(slot.id)}>
            {busy === slot.id ? "保存中" : selected ? "保存绑定" : current ? "解除绑定" : "保存绑定"}
          </button>
        </li>;
      })}
    </ul>}
    <p className="volcano-key-note">Key 1–5 对应服务器的 ARK_VIDEO_API_KEY_1–5。服务器完成配置后，绑定账号即可提交任务。</p>
  </section>;
}
