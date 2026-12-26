import { AccountChangedError, accountFetch, accountFetchJson, captureAccountGuard } from "./lib/accountFetch";

export type WorkbenchRole = "admin" | "user";
export type WorkbenchModule = "image" | "video" | "cutout" | "print" | "suite" | "remix" | "official-video" | "assets";
export type UsageModuleFilter = "all" | "official-video";
export type VolcanoCostAccess = "none" | "self" | "team";

export interface WorkbenchUser {
  accountId: string;
  volcanoCostAccess?: VolcanoCostAccess;
  volcanoKeyVerifiedAt?: string;
  volcanoBindingId?: string;
  volcanoPendingChecks?: Array<{id:string; createdAt:string}>;
  username: string;
  role: WorkbenchRole;
  volcanoVideoEnabled?: boolean;
  volcanoAccountKeyConfigured?: boolean;
  volcanoAccountKeyProvider?: "cme" | "ark";
  modules?: WorkbenchModule[];
  createdAt?: string;
  lastLoginAt?: string | null;
}

export interface UsageModelSummary {
  kind: "image" | "video";
  modelId: string;
  taskCount: number;
  successCount: number;
  failureCount: number;
  resultCount: number;
  providerTokens: number;
  unknownTokenCount?: number;
  reviewTokens?: number;
  amountUsd: number;
  billingPendingCount: number;
  billingFailedCount: number;
}

export interface UsageAccountSummary {
  accountId: string;
  username: string;
  status: "active" | "deleted";
  role: WorkbenchRole | null;
  taskCount: number;
  imageTaskCount: number;
  videoTaskCount: number;
  successCount: number;
  failureCount: number;
  resultCount: number;
  providerTokens: number;
  unknownTokenCount?: number;
  reviewTokens?: number;
  amountUsd: number;
  billingPendingCount: number;
  billingFailedCount: number;
  models: UsageModelSummary[];
  exceptions?: Array<{taskId: string; modelId: string; createdAt: string; reason: string; status: string; tokens: number}>;
  timeSeries?: Array<{ key: string; label: string; taskCount: number; providerTokens: number; reviewTokens?: number; unknownTokenCount?: number }>;
}

export interface UsageSummary {
  module: UsageModuleFilter;
  trackingStartedAt: string;
  volcanoBillingFrom?: string;
  lastSyncedAt: string | null;
  pendingSyncCount: number;
  totals: Omit<UsageAccountSummary, "accountId" | "username" | "status" | "role" | "models">;
  accounts: UsageAccountSummary[];
  range?: { from: string; to: string; groupBy: "day" | "week" | "month" } | null;
  timeSeries?: Array<{ key: string; label: string; taskCount: number; imageTaskCount: number; videoTaskCount: number; successCount: number; failureCount: number; resultCount: number; amountUsd: number; providerTokens: number }>;
  sync: {
    running: boolean;
    lastStartedAt: string | null;
    lastFinishedAt: string | null;
    lastError: string | null;
    pendingSyncCount: number;
  };
}

async function request(path: string, init?: RequestInit) {
  const { response, body } = await accountFetchJson(path, init);
  if (!response.ok) throw new Error(body?.message || "Request failed.");
  return body;
}

export async function getCurrentUser(): Promise<WorkbenchUser | null> {
  const check = captureAccountGuard();
  const response = await accountFetch("/auth/me");
  if (response.status === 401 || response.status === 412) return null;
  if (!response.ok) throw new Error("暂时无法核对登录状态。");
  const { user } = await response.json();
  check();
  return user;
}

export async function signIn(username: string, password: string): Promise<WorkbenchUser> {
  const response = await fetch("/auth/login", {
    method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.message || "Unable to sign in.");
  return body.user;
}

export async function signOut() {
  try {
    await request("/auth/logout", { method: "POST" });
    return true;
  } catch (cause) {
    // The login may already have been replaced or cleared by a 401/412.
    if (cause instanceof AccountChangedError) return false;
    throw cause;
  }
}

export async function listUsers(): Promise<WorkbenchUser[]> {
  return (await request("/admin/users")).users;
}

export async function createUser(username: string, password: string, role: WorkbenchRole, modules: WorkbenchModule[], volcanoCostAccess?: VolcanoCostAccess): Promise<WorkbenchUser> {
  return (await request("/admin/users", { method: "POST", body: JSON.stringify({ username, password, role, modules, volcanoCostAccess }) })).user;
}

export async function setCostAccess(accountId:string, access:VolcanoCostAccess, actor:string): Promise<WorkbenchUser> {
  return (await request(`/admin/users/${encodeURIComponent(accountId)}/volcano-cost-access`, {
    method:"PATCH", headers:{"X-Workbench-Account":actor}, body:JSON.stringify({access}),
  })).user;
}

export async function deleteUser(username: string) {
  await request(`/admin/users/${encodeURIComponent(username)}`, { method: "DELETE" });
}

export async function setVolcanoVideoAccess(username: string, enabled: boolean): Promise<WorkbenchUser> {
  return (await request(`/admin/users/${encodeURIComponent(username)}/volcano-video-access`, {
    method: "PATCH",
    body: JSON.stringify({ enabled }),
  })).user;
}

export async function setUserModules(username: string, modules: WorkbenchModule[]): Promise<WorkbenchUser> {
  return (await request(`/admin/users/${encodeURIComponent(username)}/modules`, {
    method: "PATCH", body: JSON.stringify({ modules }),
  })).user;
}

export async function getUsageSummary(range?: { from: string; to: string; groupBy: "day" | "week" | "month" }, module: UsageModuleFilter = "all"): Promise<UsageSummary> {
  const queryParts = [`module=${encodeURIComponent(module)}`];
  if (range) queryParts.push(`from=${encodeURIComponent(range.from)}`, `to=${encodeURIComponent(range.to)}`, `groupBy=${range.groupBy}`);
  const query = `?${queryParts.join("&")}`;
  return (await request(`/admin/usage${query}`)).usage as UsageSummary;
}

export async function syncUsage() {
  return request("/admin/usage/sync", { method: "POST" });
}
