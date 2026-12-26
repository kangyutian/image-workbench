// Cookies are shared between tabs. Bind workbench requests to the account
// shown by this tab, including when a different tab replaces the cookie.
export const sessionChangedKey = "workbench.session-change";
export const sessionInvalidEvent = "workbench:session-invalid";

export class AccountChangedError extends Error {
  constructor() { super("登录账号已切换或会话已失效，请重新登录。"); }
}

// Undefined before the first sign-in. Once released, queued requests must
// never fall back to whichever account happens to own the cookie.
type Binding = { accountId: string; controller: AbortController };
let displayedAccount: Binding | null | undefined;

function replaceBinding(next: Binding | null) {
  const previous = displayedAccount;
  displayedAccount = next;
  previous?.controller.abort(new AccountChangedError());
}

export function bindAccount(accountId: string) {
  const binding = { accountId, controller: new AbortController() };
  replaceBinding(binding);
  return () => { if (displayedAccount === binding) replaceBinding(null); };
}

// Compare bindings by identity so signing back in as the same user still
// invalidates in-flight work from an earlier login.
export function captureAccountGuard() {
  const binding = displayedAccount;
  if (binding === null) throw new AccountChangedError();
  return () => {
    if (binding !== displayedAccount) throw new AccountChangedError();
  };
}

export function notifySessionChange() {
  try { localStorage.setItem(sessionChangedKey, String(Date.now())); }
  catch { /* Focus checks and the request guard also work without storage. */ }
}

export async function accountFetch(path: string, init: RequestInit = {}) {
  const check = captureAccountGuard();
  const headers: Record<string, string> = {};
  const provided = new Headers(init.headers);
  const actor = provided.get("X-Workbench-Account") || displayedAccount?.accountId;
  if (displayedAccount && (!actor || actor !== displayedAccount.accountId)) throw new AccountChangedError();
  provided.delete("X-Workbench-Account");
  if (init.body instanceof FormData) provided.delete("Content-Type");
  provided.forEach((value, key) => { headers[key] = value; });
  if (actor) headers["X-Workbench-Account"] = actor;
  // Keep the caller's timeout/cancellation while also stopping raw media reads
  // that have already received their response headers when the tab signs out.
  const session = displayedAccount?.controller.signal;
  const signal = session && init.signal ? AbortSignal.any([session, init.signal]) : session ?? init.signal;
  const response = await fetch(path, { ...init, cache: "no-store", headers, signal });
  check();
  if (displayedAccount && (response.status === 412 || response.status === 401)) {
    replaceBinding(null);
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(sessionInvalidEvent, { detail: actor }));
  }
  return response;
}

export async function accountFetchJson(path: string, init?: RequestInit, fallback: unknown = {}) {
  const check = captureAccountGuard();
  if (typeof init?.body === "string") {
    const headers = new Headers(init.headers);
    if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    init = { ...init, headers };
  }
  const response = await accountFetch(path, init);
  const body = await response.json().catch(() => fallback);
  // Fetch resolves at the headers. A switch while decoding a large body
  // must also stop dependent operations such as staged image submission.
  check();
  return { response, body };
}
