// Cookies are shared between tabs. Bind workbench requests to the account
// shown by this tab, including when a different tab replaces the cookie.
export const sessionChangedKey = "workbench.session-change";
export const sessionInvalidEvent = "workbench:session-invalid";
let displayedAccount = "";

export function bindAccount(accountId: string) {
  displayedAccount = accountId;
  return () => { if (displayedAccount === accountId) displayedAccount = ""; };
}

export function notifySessionChange() {
  try { localStorage.setItem(sessionChangedKey, String(Date.now())); }
  catch { /* Focus checks and the request guard also work without storage. */ }
}

export async function accountFetch(path:string, init:RequestInit = {}) {
  const headers:Record<string,string> = {};
  const provided = new Headers(init.headers);
  const actor = provided.get("X-Workbench-Account") || displayedAccount;
  provided.delete("X-Workbench-Account");
  provided.forEach((value,key)=>{ headers[key]=value; });
  if (actor) headers["X-Workbench-Account"]=actor;
  const response = await fetch(path, {...init,cache:"no-store",headers});
  if (actor && actor===displayedAccount && (response.status===412 || response.status===401)) {
    window.dispatchEvent(new CustomEvent(sessionInvalidEvent, {detail:actor}));
  }
  return response;
}
