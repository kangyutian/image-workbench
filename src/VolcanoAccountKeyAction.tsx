import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { KeyRound, X } from "lucide-react";

type KeyProvider = "cme" | "ark";

export function VolcanoAccountKeyAction({ username, configured, configuredProvider }: { username: string; configured: boolean; configuredProvider?: KeyProvider }) {
  const [saved, setSaved] = useState(configured);
  const [editing, setEditing] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [provider, setProvider] = useState<KeyProvider>(configuredProvider ?? "cme");
  const [savedProvider, setSavedProvider] = useState<KeyProvider>(configuredProvider ?? "cme");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (editing) dialog.current?.showModal();
  }, [editing]);

  function close() {
    setApiKey("");
    setError("");
    setProvider(savedProvider);
    dialog.current?.close();
    setEditing(false);
    trigger.current?.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/admin/users/${encodeURIComponent(username)}/volcano-api-key`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: apiKey.trim(), provider }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.configured !== true) throw new Error(data.message || "保存失败，请稍后重试。");
      setSaved(true);
      setSavedProvider(provider);
      setApiKey("");
      dialog.current?.close();
      setEditing(false);
      trigger.current?.focus();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败，请稍后重试。");
    } finally {
      setSaving(false);
    }
  }

  return <>
    <button ref={trigger} className="volcano-account-key-button" type="button" onClick={() => setEditing(true)}
      aria-label={`${saved ? "更换" : "填写"} ${username} 的视频 API Key`}>
      <KeyRound size={15} aria-hidden="true" />{saved ? "更换 Key" : "填写 Key"}
    </button>
    {editing && createPortal(<dialog ref={dialog} className="user-dialog volcano-account-key-dialog" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); if (!saving) close(); }}>
      <form onSubmit={(event) => void submit(event)}>
        <header>
          <div><h2 id={titleId}>{saved ? "更换视频 API Key" : "填写视频 API Key"}</h2><p>账号 {username}</p></div>
          <button className="icon-button" type="button" aria-label="关闭" onClick={close} disabled={saving}><X size={18} /></button>
        </header>
        <label className="field">
          <span>Key 来源</span>
          <select value={provider} disabled={saving} onChange={(event) => setProvider(event.target.value as KeyProvider)}>
            <option value="cme">移动云 MoMA</option>
            <option value="ark">火山方舟直连</option>
          </select>
        </label>
        <label className="field">
          <span>API Key</span>
          <input autoFocus type="password" value={apiKey} autoComplete="off" spellCheck={false} maxLength={512}
            required disabled={saving} onChange={(event) => setApiKey(event.target.value)} />
        </label>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <footer>
          <button className="secondary-button" type="button" onClick={close} disabled={saving}>取消</button>
          <button className="create-user-button" type="submit" disabled={saving || !apiKey.trim()}>{saving ? "保存中" : "保存 Key"}</button>
        </footer>
      </form>
    </dialog>, document.body)}
  </>;
}
