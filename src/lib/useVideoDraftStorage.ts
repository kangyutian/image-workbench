import { useLayoutEffect, useRef, useState } from "react";
import { newVideoDraft, type VideoDraft } from "./volcanoVideoDrafts";

type Drafts = { editor: VideoDraft; drafts: VideoDraft[] };
const storeName = "accounts";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("workbench-volcano-video-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("请关闭其他工作台页面后重试。"));
    request.onsuccess = () => resolve(request.result);
  });
}

function validDraft(draft: VideoDraft) {
  return draft && typeof draft.id === "string" && draft.id.length > 0
    && typeof draft.model === "string" && typeof draft.prompt === "string"
    && typeof draft.ratio === "string" && typeof draft.resolution === "string"
    && (draft.error === undefined || typeof draft.error === "string")
    && Number.isFinite(draft.duration) && typeof draft.generateAudio === "boolean"
    && Array.isArray(draft.referenceImages) && draft.referenceImages.every(file => file instanceof File)
    && Array.isArray(draft.references) && draft.references.every(ref => ["image", "video", "audio"].includes(ref?.type))
    && Array.isArray(draft.staged) && draft.staged.every(item => item?.stagedUploadId)
    && draft.staged.length <= draft.referenceImages.length
    && (draft.pending === undefined || (["unknown", "absent"].includes(draft.pending) && draft.staged.length === draft.referenceImages.length));
}

function restore(db: IDBDatabase, scope: string): Promise<Drafts> {
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).get(scope);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const state = request.result;
      if (state === undefined) resolve({ editor: newVideoDraft(), drafts: [] });
      else if (validDraft(state?.editor) && Array.isArray(state.drafts) && state.drafts.every(validDraft)) resolve(state);
      else reject(new Error("已保存的草稿内容不完整。"));
    };
  });
}

// File objects are stored as native blobs, without base64 copies in the text fields.
// Start each transaction synchronously, including on the last edit before unmount.
function persist(db: IDBDatabase, scope: string, state: Drafts): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite");
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    transaction.objectStore(storeName).put(state, scope);
  });
}

export function useVideoDraftStorage(scope: string) {
  const [state, setState] = useState<Drafts | null>(null);
  const current = useRef<Drafts | null>(null);
  const database = useRef<IDBDatabase | null>(null);
  const [storageError, setStorageError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useLayoutEffect(() => {
    let live = true;
    let db: IDBDatabase | undefined;
    async function load() {
      if (!scope?.trim()) throw new Error("无法识别当前账号。");
      db = await openDatabase();
      if (!live) { db.close(); return; }
      const restored = await restore(db, scope);
      if (!live) return;
      database.current = db;
      current.current = restored;
      setState(restored);
    }
    void load().catch(cause => {
      db?.close();
      if (live) setStorageError(`草稿恢复失败，未覆盖已保存的内容。请检查浏览器存储权限后重试。${cause instanceof Error ? cause.message : ""}`);
    });
    return () => {
      live = false;
      database.current = null;
      db?.close();
    };
  }, [scope, attempt]);

  async function update(change: (previous: Drafts) => Drafts, waitForCommit = false) {
    const db = database.current;
    if (!db || !current.current) return false;
    const next = change(current.current);
    function publish() {
      current.current = next;
      setState(next);
    }
    if (!waitForCommit) publish();
    try {
      await persist(db, scope, next);
      if (database.current !== db) return false;
      if (waitForCommit) publish();
      setStorageError("");
      return true;
    } catch {
      if (database.current === db) setStorageError("草稿保存失败。请检查浏览器存储空间及权限，保存成功前请勿刷新或离开页面。");
      return false;
    }
  }

  function retryStorage() {
    if (state) void update(previous => previous);
    else { setStorageError(""); setAttempt(value => value + 1); }
  }

  return { state, update, storageError, retryStorage, active: () => database.current !== null };
}
