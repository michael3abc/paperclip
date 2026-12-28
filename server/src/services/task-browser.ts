import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { z } from "zod";
import {
  TASK_BROWSER_LINUX_LABEL, taskBrowserProfileChoiceSchema, taskBrowserProfileNameSchema, taskBrowserSessionSchema,
  taskBrowserTiny11ControlErrorCodeSchema, type TaskBrowserSession,
} from "@paperclipai/shared";
import { conflict, HttpError, notFound, tooManyRequests } from "../errors.js";

const alternate = z.object({ name: taskBrowserProfileNameSchema, label: z.string().min(1).max(120) }).optional();
const upstreamSession = taskBrowserSessionSchema.omit({ control: true }).extend({
  alternate,
  id: z.string().min(1), issueId: z.string(), companyId: z.string(),
  control: z.object({ mode: z.enum(["agent", "human"]), userId: z.string().optional(), since: z.string() }),
});
const upstreamPersonalProfile = taskBrowserSessionSchema.pick({ profile: true, label: true, backend: true }).extend({
  profile: taskBrowserProfileNameSchema.nullable(), alternate,
});
const upstreamError = z.object({ error: z.string(), profile: taskBrowserProfileNameSchema.optional() });
const tiny11ControlErrors = {
  tiny11_agent_active: [409, "Agent 正在操作 Tiny11 Chrome，請等它完成後再點一次畫面。"],
  tiny11_lock_busy: [409, "Tiny11 Chrome 正由其他入口（桌面或本機工具）使用，現在無法接手。"],
  tiny11_unavailable: [503, "Tiny11 Chrome 目前離線（VM 或接手服務未執行），不會改用其他瀏覽器。"],
} as const;
const openErrors = {
  viewer_forbidden: [403, "此帳號無法開啟指定的桌面。"],
  profile_in_use: [409, "此瀏覽器設定檔正在其他任務使用中。"],
  session_mode_conflict: [409, "此任務已有其他瀏覽器工作階段。請先關閉該瀏覽器。"],
  automation_profile: [409, "這個設定檔已有自動化瀏覽器資料，無法以同意模式開啟。"],
  consent_profile: [409, "這個設定檔只能以同意模式開啟。"],
  session_closing: [409, "瀏覽器正在關閉，請稍後再開啟。"],
  session_limit: [429, "瀏覽器工作階段已達上限。請關閉一個瀏覽器後再試。"],
  service_stopping: [503, "瀏覽器服務正在停止，請稍後再試。"],
  forbidden_role: [403, "瀏覽器服務尚未支援從 Paperclip 開啟。"],
  profile_not_configured: [404, "此任務的 Agent 沒有可用的瀏覽器設定檔。"],
  profile_not_found: [404, "瀏覽器設定檔資料目錄已不存在。"],
  chrome_profile_not_found: [404, "Chrome 使用者目錄已不存在。"],
  session_chrome_profile_conflict: [409, "此任務已開啟另一個 Chrome 使用者。請先關閉瀏覽器。"],
  agent_profile_not_configured: [503, "瀏覽器主機設定檔無法使用。"],
  profile_policy_unavailable: [503, "無法向 Paperclip 查詢此任務的瀏覽器設定檔。"],
  tiny11_unavailable: tiny11ControlErrors.tiny11_unavailable,
} as const;

export function taskBrowserPersonalProfile(name: string, backend: TaskBrowserSession["backend"] = "linux", label?: string | null) {
  return { name, backend, label: backend === "tiny11" ? label ?? "Tiny11 Chrome" : TASK_BROWSER_LINUX_LABEL };
}
type UpstreamSession = z.infer<typeof upstreamSession>;
export type BrowserScope = { issueId: string; companyId: string };
type Ticket = BrowserScope & { sessionId: string; userId: string; viewerId: string; expiresAt: number };
/** HOM-1173: the human control episode Paperclip granted to one mounted viewer. */
type Binding = BrowserScope & { sessionId: string; userId: string; viewerId: string; lease: string };
export type TaskBrowserConfig = { url?: string; tokenFile?: string; personalProfile?: string; policyTokenFile?: string };
export type TaskBrowserAutoRelease = {
  scope: BrowserScope; sessionId: string; reason: "viewer_disconnected" | "unbound_control";
};
export type TaskBrowserOptions = {
  /** How long a disconnected controller (or unbound human control) keeps control. */
  graceMs?: number;
  audit?: (event: TaskBrowserAutoRelease) => Promise<void> | void;
  onError?: (error: unknown) => void;
};
export const TASK_BROWSER_RELEASE_GRACE_MS = 120_000;
const newSecret = (bytes: number) => randomBytes(bytes).toString("base64url");

/** Owns the private companion protocol. Never returns its credentials or CDP endpoint. */
export class TaskBrowser {
  readonly configured: boolean;
  readonly personalProfile: string | null;
  readonly scopedProfiles: boolean;
  private readonly base?: URL;
  private token?: Promise<string>;
  private readonly tickets = new Map<string, Ticket>();
  // Paperclip is the only companion role that changes control, so these in-memory
  // maps plus the per-session queue make every control change check-then-set.
  private readonly bindings = new Map<string, Binding>();
  private readonly viewers = new Map<string, number>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly queues = new Map<string, Promise<void>>();
  private disposed = false;
  constructor(private readonly config: TaskBrowserConfig, private readonly now = Date.now,
    private readonly options: TaskBrowserOptions = {}) {
    if (Boolean(config.url) !== Boolean(config.tokenFile)) throw new Error("Both task-browser settings are required");
    this.configured = Boolean(config.url && config.tokenFile);
    this.scopedProfiles = this.configured && Boolean(config.policyTokenFile);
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
    const profileLookup = path.startsWith("/v1/profiles/personal?");
    const control = init.method === "POST" && /^\/v1\/sessions\/[^/]+\/control$/.test(path);
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    if (init.body) headers.set("Content-Type", "application/json");
    try {
      const response = await fetch(new URL(path, this.base), { ...init, redirect: "error",
        headers,
        signal: AbortSignal.timeout(opening ? 45_000 : 10_000) });
      if (!response.ok) {
        if (opening || profileLookup) {
          const parsed = upstreamError.safeParse(await response.json().catch(() => null));
          if (parsed.success && Object.hasOwn(openErrors, parsed.data.error)) {
            const code = parsed.data.error as keyof typeof openErrors;
            const [expectedStatus, message] = openErrors[code];
            if (response.status === expectedStatus) {
              throw new HttpError(code === "forbidden_role" ? 502 : expectedStatus, message, { code, ...(
                parsed.data.profile ? { profile: parsed.data.profile } : {}
              ) });
            }
          }
        } else if (control) {
          const body = await response.json().catch(() => null);
          const code = taskBrowserTiny11ControlErrorCodeSchema.safeParse(body?.error);
          if (code.success) {
            const [expectedStatus, message] = tiny11ControlErrors[code.data];
            if (response.status === expectedStatus) throw new HttpError(expectedStatus, message, { code: code.data });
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
  private async sessions(filters: Record<string, string> = {}) {
    const query = new URLSearchParams(filters).toString();
    const response = await this.request(query ? `/v1/sessions?${query}` : "/v1/sessions");
    try { return z.array(upstreamSession).parse(await response.json()); }
    catch { throw new HttpError(502, "Task browser returned an invalid session list"); }
  }
  async session(scope: BrowserScope, userId?: string) {
    const sessions = await this.sessions({ issueId: scope.issueId, companyId: scope.companyId, ...(userId && this.scopedProfiles ? { userId } : {}) });
    return sessions.find(session => session.issueId === scope.issueId && session.companyId === scope.companyId
      && session.state !== "closed") ?? null;
  }
  async personalProfileHolder(scope: BrowserScope, profile: string) {
    const sessions = await this.sessions({ companyId: scope.companyId, profile });
    return sessions.find(session => session.companyId === scope.companyId && session.profile === profile
      && session.state !== "closed" && session.issueId !== scope.issueId) ?? null;
  }
  async profileChoices(companyId: string) {
    const response = await this.request(`/v1/profiles?${new URLSearchParams({ companyId })}`);
    const choices = z.array(taskBrowserProfileChoiceSchema).safeParse(await response.json().catch(() => null));
    if (!choices.success) throw new HttpError(502, "Task browser returned invalid profile choices");
    return choices.data;
  }
  async authorizeProfileClient(scope: BrowserScope, challenge: string, runToken: string) {
    const response = await this.request("/v1/profiles/authorize", {
      method: "POST", headers: { "X-Paperclip-Source-Run-Token": runToken },
      body: JSON.stringify({ ...scope, challenge }),
    });
    await response.body?.cancel();
  }
  async resolvePersonalProfile(scope: BrowserScope, userId?: string): Promise<
    (ReturnType<typeof taskBrowserPersonalProfile> & { alternate?: z.infer<typeof alternate> }) | null
  > {
    if (!this.scopedProfiles) return this.personalProfile ? taskBrowserPersonalProfile(this.personalProfile) : null;
    const response = await this.request(`/v1/profiles/personal?${new URLSearchParams({ ...scope, ...(userId && { userId }) })}`);
    const parsed = upstreamPersonalProfile.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new HttpError(502, "Task browser returned an invalid personal browser profile");
    const { profile, backend, label } = parsed.data;
    return profile ? { ...taskBrowserPersonalProfile(profile, backend, label), alternate: parsed.data.alternate } : null;
  }
  async openPersonalProfile(scope: BrowserScope, userId?: string, desktop?: string) {
    if (desktop) {
      const choice = this.scopedProfiles && userId ? await this.resolvePersonalProfile(scope, userId) : null;
      if (!choice?.alternate ||
          (desktop !== choice.alternate.name && desktop !== choice.name)) {
        throw new HttpError(403, "此帳號無法開啟指定的桌面。");
      }
    }
    const profile = this.personalProfile;
    if (!this.scopedProfiles && !profile) throw notFound("Personal browser profile is not configured");
    const response = await this.request("/v1/sessions", {
      method: "POST", body: JSON.stringify({ ...scope, ...(this.scopedProfiles ? { policySelect: true } : { profile }), ...(desktop && { desktop, userId }), consent: true }),
    });
    const parsed = upstreamSession.safeParse(await response.json().catch(() => null));
    if (!parsed.success || parsed.data.issueId !== scope.issueId || parsed.data.companyId !== scope.companyId
      || !parsed.data.profile || (desktop && (parsed.data.profile !== desktop || parsed.data.backend !== "tiny11"))
      || (!this.scopedProfiles && parsed.data.profile !== profile)
      || !parsed.data.consent || parsed.data.state !== "ready") {
      throw new HttpError(502, "Task browser returned an invalid personal browser session");
    }
    return { ...parsed.data, profile: parsed.data.profile };
  }
  publicSession(session: UpstreamSession, userId: string): TaskBrowserSession {
    const isMe = session.control.mode === "human" && session.control.userId === userId;
    const binding = this.bindings.get(session.id);
    return { id: session.id, state: session.state,
      control: { mode: session.control.mode, isMe, since: session.control.since,
        ...(isMe && binding?.userId === userId ? { lease: binding.lease } : {}) },
      takeoverRequest: session.takeoverRequest, createdAt: session.createdAt, pageTitle: session.pageTitle,
      profile: session.profile, consent: session.consent,
      backend: session.backend, label: session.label, backendStatus: session.backendStatus };
  }
  async readySession(scope: BrowserScope) {
    const session = await this.session(scope);
    if (!session) throw notFound("Browser session not found");
    if (session.state !== "ready") throw conflict("Browser session is not ready");
    return session;
  }
  mint(scope: BrowserScope, sessionId: string, userId: string, viewerId = newSecret(18)) {
    for (const [key, value] of this.tickets) if (value.expiresAt <= this.now()) this.tickets.delete(key);
    if (this.tickets.size >= 2048) throw tooManyRequests("Too many pending browser viewer tickets");
    const ticket = newSecret(32);
    const expiresAt = this.now() + 60_000;
    this.tickets.set(ticket, { ...scope, sessionId, userId, viewerId, expiresAt });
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
    for (const [sessionId, binding] of this.bindings) {
      if (binding.issueId !== issueId) continue;
      this.bindings.delete(sessionId);
      this.cancelRelease(sessionId);
    }
  }

  /** Runs control changes for one session one at a time. */
  private exclusive<T>(sessionId: string, task: () => Promise<T>) {
    const run = (this.queues.get(sessionId) ?? Promise.resolve()).then(task);
    const tail = run.then(() => undefined, () => undefined);
    this.queues.set(sessionId, tail);
    void tail.then(() => { if (this.queues.get(sessionId) === tail) this.queues.delete(sessionId); });
    return run;
  }
  private async setControl(sessionId: string, body: { mode: "human"; userId: string } | { mode: "agent" }) {
    const response = await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}/control`, {
      method: "POST", body: JSON.stringify(body) });
    await response.body?.cancel();
  }
  private viewerKey(sessionId: string, userId: string, viewerId: string) {
    return JSON.stringify([sessionId, userId, viewerId]);
  }
  private live(binding: Binding) {
    return (this.viewers.get(this.viewerKey(binding.sessionId, binding.userId, binding.viewerId)) ?? 0) > 0;
  }
  private cancelRelease(sessionId: string) {
    clearTimeout(this.timers.get(sessionId));
    this.timers.delete(sessionId);
  }
  private scheduleRelease(sessionId: string, lease: string | null) {
    this.cancelRelease(sessionId);
    if (this.disposed) return;
    const timer = setTimeout(() => {
      if (this.timers.get(sessionId) === timer) this.timers.delete(sessionId);
      this.expire(sessionId, lease).catch(error => {
        this.options.onError?.(error);
        // The companion was unavailable: try again later while the same episode is still due.
        const binding = this.bindings.get(sessionId);
        const due = lease ? binding?.lease === lease && !this.live(binding) : !binding;
        if (due && !this.timers.has(sessionId)) this.scheduleRelease(sessionId, lease);
      });
    }, this.options.graceMs ?? TASK_BROWSER_RELEASE_GRACE_MS);
    timer.unref?.();
    this.timers.set(sessionId, timer);
  }
  /**
   * Human control that no current viewer episode owns (a lost take response, or a
   * Paperclip restart) returns to the agent after the grace period unless a take
   * binds it first. Repeated observations keep the first deadline.
   */
  observe(session: UpstreamSession) {
    if (session.state !== "ready" || session.control.mode !== "human") return;
    if (this.bindings.has(session.id) || this.timers.has(session.id)) return;
    this.scheduleRelease(session.id, null);
  }
  /** Startup sweep: finds human control left from before this process started. */
  async sweep() {
    if (!this.configured) return;
    for (const session of await this.sessions()) this.observe(session);
  }
  /**
   * Registers one live WS connection of a viewer. The returned function is
   * idempotent; when the controlling viewer has no connection left, its control
   * returns to the agent after the grace period unless that viewer reconnects.
   */
  viewerOpened(sessionId: string, userId: string, viewerId: string) {
    const key = this.viewerKey(sessionId, userId, viewerId);
    this.viewers.set(key, (this.viewers.get(key) ?? 0) + 1);
    const binding = this.bindings.get(sessionId);
    if (binding?.userId === userId && binding.viewerId === viewerId) this.cancelRelease(sessionId);
    let closed = false;
    return () => {
      if (closed) return;
      closed = true;
      const count = (this.viewers.get(key) ?? 1) - 1;
      if (count > 0) this.viewers.set(key, count); else this.viewers.delete(key);
      const current = this.bindings.get(sessionId);
      if (count <= 0 && current?.userId === userId && current.viewerId === viewerId) this.scheduleRelease(sessionId, current.lease);
    };
  }
  /**
   * Takes control for a connected viewer of this user. Agent control and this
   * user's own control (another viewer, or an unbound take) can be taken;
   * another human's control cannot.
   */
  async take(scope: BrowserScope, userId: string, viewerId: string) {
    const { id } = await this.readySession(scope);
    return this.exclusive(id, async () => {
      const session = await this.readySession(scope);
      if (session.id !== id) throw conflict("Browser session changed; refresh its status");
      if (session.control.mode === "human" && session.control.userId !== userId) throw conflict("Another user controls this browser");
      const binding: Binding = { ...scope, sessionId: id, userId, viewerId, lease: newSecret(18) };
      if (!this.live(binding)) throw conflict("Connect this browser viewer before taking control");
      try { await this.setControl(id, { mode: "human", userId }); }
      catch (error) {
        const details = error instanceof HttpError ? error.details as { code?: string } | undefined : undefined;
        if (taskBrowserTiny11ControlErrorCodeSchema.safeParse(details?.code).success) throw error;
        // Unknown outcome. A previous episode of this user stays current; otherwise
        // control may now be human without any viewer, so schedule its return.
        if (!this.bindings.has(id) && !this.timers.has(id)) this.scheduleRelease(id, null);
        throw error;
      }
      this.cancelRelease(id);
      this.bindings.set(id, binding);
      return { sessionId: id, lease: binding.lease };
    });
  }
  /**
   * Returns control to the agent only when `lease` is still the current episode
   * of this user. Without a lease (a pre-HOM-1173 viewer), it releases only
   * this user's unbound control. Every other case is a no-op.
   */
  async release(scope: BrowserScope, userId: string, lease?: string) {
    const found = await this.session(scope);
    if (!found) return { released: false as const };
    return this.exclusive(found.id, async () => {
      const binding = this.bindings.get(found.id);
      const current = lease ? binding?.userId === userId && binding.lease === lease : !binding;
      if (!current) return { released: false as const };
      const session = await this.session(scope);
      if (!session || session.id !== found.id || session.state !== "ready"
        || session.control.mode !== "human" || session.control.userId !== userId) {
        if (binding) this.bindings.delete(found.id);
        return { released: false as const };
      }
      await this.setControl(found.id, { mode: "agent" });
      this.bindings.delete(found.id);
      this.cancelRelease(found.id);
      return { released: true as const, sessionId: found.id };
    });
  }
  private async expire(sessionId: string, lease: string | null) {
    await this.exclusive(sessionId, async () => {
      const binding = this.bindings.get(sessionId);
      if (lease ? binding?.lease !== lease : binding) return;
      if (binding && this.live(binding)) return;
      let session: UpstreamSession;
      try {
        const response = await this.request(`/v1/sessions/${encodeURIComponent(sessionId)}`);
        session = upstreamSession.parse(await response.json());
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) { this.bindings.delete(sessionId); return; }
        throw error;
      }
      const owner = binding?.userId ?? session.control.userId;
      if (session.state !== "ready" || session.control.mode !== "human" || session.control.userId !== owner) {
        this.bindings.delete(sessionId);
        return;
      }
      await this.setControl(sessionId, { mode: "agent" });
      this.bindings.delete(sessionId);
      await this.options.audit?.({ scope: { issueId: session.issueId, companyId: session.companyId }, sessionId,
        reason: binding ? "viewer_disconnected" : "unbound_control" });
    });
  }
  /** Stops pending automatic releases (process shutdown). */
  dispose() {
    this.disposed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
