import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { z } from "zod";
import { taskBrowserProfileNameSchema, type TaskBrowserSession } from "@paperclipai/shared";
import { conflict, HttpError, notFound, tooManyRequests } from "../errors.js";

const upstreamSession = z.object({
  id: z.string().min(1), issueId: z.string(), companyId: z.string(),
  state: z.enum(["starting", "ready", "closing", "closed"]),
  control: z.object({ mode: z.enum(["agent", "human"]), userId: z.string().optional(), since: z.string() }),
  takeoverRequest: z.object({ reason: z.string(), at: z.string() }).nullable(),
  createdAt: z.string(), pageTitle: z.string().nullable(),
  profile: taskBrowserProfileNameSchema.nullable().default(null),
  consent: z.boolean().default(false),
});
const upstreamError = z.object({ error: z.string() });
const openErrors = {
  profile_in_use: [409, "Linux Chrome 正在其他任務使用中。"],
  session_mode_conflict: [409, "此任務已有其他瀏覽器工作階段。請關閉該瀏覽器後再開啟 Linux Chrome。"],
  automation_profile: [409, "這個設定檔已有自動化瀏覽器資料，無法以同意模式開啟。"],
  consent_profile: [409, "這個設定檔只能以同意模式開啟。"],
  session_closing: [409, "瀏覽器正在關閉，請稍後再開啟。"],
  session_limit: [429, "Linux Chrome 工作階段已達上限。請關閉一個瀏覽器後再試。"],
  service_stopping: [503, "瀏覽器服務正在停止，請稍後再試。"],
  forbidden_role: [403, "瀏覽器服務尚未支援從 Paperclip 開啟。"],
} as const;
export type BrowserScope = { issueId: string; companyId: string };
type Ticket = BrowserScope & { sessionId: string; userId: string; expiresAt: number };
export type TaskBrowserConfig = { url?: string; tokenFile?: string; personalProfile?: string };

/** Owns the private companion protocol. Never returns its credentials or CDP endpoint. */
export class TaskBrowser {
  readonly configured: boolean;
  readonly personalProfile: string | null;
  private readonly base?: URL;
  private token?: Promise<string>;
  private readonly tickets = new Map<string, Ticket>();
  constructor(private readonly config: TaskBrowserConfig, private readonly now = Date.now) {
    if (Boolean(config.url) !== Boolean(config.tokenFile)) throw new Error("Both task-browser settings are required");
    this.configured = Boolean(config.url && config.tokenFile);
    if (config.personalProfile !== undefined && !taskBrowserProfileNameSchema.safeParse(config.personalProfile).success) {
      throw new Error("PAPERCLIP_TASK_BROWSER_PERSONAL_PROFILE must match ^[a-z0-9-]{1,40}$");
    }
    this.personalProfile = this.configured ? config.personalProfile ?? null : null;
    if (config.url) {
      const url = new URL(config.url);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
        throw new Error("Task-browser URL must be an HTTP(S) origin without credentials");
      }
      this.base = url;
    }
  }
  requireConfigured() { if (!this.configured) throw notFound("Task browser is not configured"); }
  private credentials() {
    this.requireConfigured();
    return this.token ??= (async () => {
      try {
        const file = await open(this.config.tokenFile!, "r");
        try {
          const buffer = Buffer.alloc(4097);
          const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
          const value = buffer.subarray(0, bytesRead).toString("utf8").trim();
          if (bytesRead > 4096 || !/^[\x21-\x7e]+$/.test(value)) throw new Error("invalid");
          return value;
        } finally { await file.close(); }
      } catch { throw new HttpError(503, "Task browser credential file is unavailable or invalid"); }
    })();
  }
  async request(path: string, init: RequestInit = {}) {
    const token = await this.credentials();
    const opening = path === "/v1/sessions" && init.method === "POST";
    try {
      const response = await fetch(new URL(path, this.base), { ...init, redirect: "error",
        headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
        signal: AbortSignal.timeout(opening ? 45_000 : 10_000) });
      if (!response.ok) {
        if (opening) {
          const parsed = upstreamError.safeParse(await response.json().catch(() => null));
          if (parsed.success && Object.hasOwn(openErrors, parsed.data.error)) {
            const code = parsed.data.error as keyof typeof openErrors;
            const [expectedStatus, message] = openErrors[code];
            if (response.status === expectedStatus) {
              throw new HttpError(code === "forbidden_role" ? 502 : expectedStatus, message, { code });
            }
          }
        } else {
          await response.body?.cancel();
        }
        if (response.status === 404) throw notFound("Browser session not found");
        if (response.status === 409) throw conflict("Browser session changed; refresh its status");
        throw new HttpError(502, "Task browser service rejected the request");
      }
      return response;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, "Task browser service is unavailable");
    }
  }
  private async sessions(filters: Record<string, string>) {
    const response = await this.request(`/v1/sessions?${new URLSearchParams(filters)}`);
    try { return z.array(upstreamSession).parse(await response.json()); }
    catch { throw new HttpError(502, "Task browser returned an invalid session list"); }
  }
  async session(scope: BrowserScope) {
    const sessions = await this.sessions({ issueId: scope.issueId, companyId: scope.companyId });
    return sessions.find(session => session.issueId === scope.issueId && session.companyId === scope.companyId
      && session.state !== "closed") ?? null;
  }
  async personalProfileHolder(scope: BrowserScope, profile: string) {
    const sessions = await this.sessions({ companyId: scope.companyId, profile });
    return sessions.find(session => session.companyId === scope.companyId && session.profile === profile
      && session.state !== "closed" && session.issueId !== scope.issueId) ?? null;
  }
  async openPersonalProfile(scope: BrowserScope) {
    const profile = this.personalProfile;
    if (!profile) throw notFound("Linux Chrome is not configured");
    const response = await this.request("/v1/sessions", {
      method: "POST", body: JSON.stringify({ ...scope, profile, consent: true }),
    });
    const parsed = upstreamSession.safeParse(await response.json().catch(() => null));
    if (!parsed.success || parsed.data.issueId !== scope.issueId || parsed.data.companyId !== scope.companyId
      || parsed.data.profile !== profile || !parsed.data.consent || parsed.data.state !== "ready") {
      throw new HttpError(502, "Task browser returned an invalid Linux Chrome session");
    }
    return parsed.data;
  }
  publicSession(session: z.infer<typeof upstreamSession>, userId: string): TaskBrowserSession {
    return { id: session.id, state: session.state,
      control: { mode: session.control.mode, isMe: session.control.mode === "human" && session.control.userId === userId, since: session.control.since },
      takeoverRequest: session.takeoverRequest, createdAt: session.createdAt, pageTitle: session.pageTitle,
      profile: session.profile, consent: session.consent };
  }
  async readySession(scope: BrowserScope) {
    const session = await this.session(scope);
    if (!session) throw notFound("Browser session not found");
    if (session.state !== "ready") throw conflict("Browser session is not ready");
    return session;
  }
  mint(scope: BrowserScope, sessionId: string, userId: string) {
    for (const [key, value] of this.tickets) if (value.expiresAt <= this.now()) this.tickets.delete(key);
    if (this.tickets.size >= 2048) throw tooManyRequests("Too many pending browser viewer tickets");
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = this.now() + 60_000;
    this.tickets.set(ticket, { ...scope, sessionId, userId, expiresAt });
    return { ticket, expiresAt: new Date(expiresAt).toISOString(),
      wsPath: `/api/issues/${encodeURIComponent(scope.issueId)}/browser-session/vnc?ticket=${ticket}` };
  }
  consume(ticket: string, scope: BrowserScope, userId: string) {
    const value = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    if (!value || value.expiresAt <= this.now() || value.issueId !== scope.issueId
      || value.companyId !== scope.companyId || value.userId !== userId) return null;
    return value;
  }
  async upstreamSocket(sessionId: string, userId: string) {
    const token = await this.credentials();
    const url = new URL(`/v1/sessions/${encodeURIComponent(sessionId)}/vnc`, this.base);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("userId", userId);
    return { url: url.toString(), headers: { Authorization: `Bearer ${token}` } };
  }
  invalidate(issueId: string) {
    for (const [key, value] of this.tickets) if (value.issueId === issueId) this.tickets.delete(key);
  }
}
