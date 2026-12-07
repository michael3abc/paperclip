import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { z } from "zod";
import type { TaskBrowserSession } from "@paperclipai/shared";
import { conflict, HttpError, notFound, tooManyRequests } from "../errors.js";

const upstreamSession = z.object({
  id: z.string().min(1), issueId: z.string(), companyId: z.string(),
  state: z.enum(["starting", "ready", "closing", "closed"]),
  control: z.object({ mode: z.enum(["agent", "human"]), userId: z.string().optional(), since: z.string() }),
  takeoverRequest: z.object({ reason: z.string(), at: z.string() }).nullable(),
  createdAt: z.string(), pageTitle: z.string().nullable(),
});
export type BrowserScope = { issueId: string; companyId: string };
type Ticket = BrowserScope & { sessionId: string; userId: string; expiresAt: number };
export type TaskBrowserConfig = { url?: string; tokenFile?: string };

/** Owns the private companion protocol. Never returns its credentials or CDP endpoint. */
export class TaskBrowser {
  readonly configured: boolean;
  private readonly base?: URL;
  private token?: Promise<string>;
  private readonly tickets = new Map<string, Ticket>();
  constructor(private readonly config: TaskBrowserConfig, private readonly now = Date.now) {
    if (Boolean(config.url) !== Boolean(config.tokenFile)) throw new Error("Both task-browser settings are required");
    this.configured = Boolean(config.url && config.tokenFile);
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
    try {
      const response = await fetch(new URL(path, this.base), { ...init, redirect: "error",
        headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
        signal: AbortSignal.timeout(10_000) });
      if (!response.ok) {
        await response.body?.cancel();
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
  async session(scope: BrowserScope) {
    const response = await this.request(`/v1/sessions?issueId=${encodeURIComponent(scope.issueId)}`);
    let sessions: z.infer<typeof upstreamSession>[];
    try { sessions = z.array(upstreamSession).parse(await response.json()); }
    catch { throw new HttpError(502, "Task browser returned an invalid session list"); }
    return sessions.find(session => session.issueId === scope.issueId && session.companyId === scope.companyId
      && session.state !== "closed") ?? null;
  }
  publicSession(session: z.infer<typeof upstreamSession>, userId: string): TaskBrowserSession {
    return { id: session.id, state: session.state,
      control: { mode: session.control.mode, isMe: session.control.mode === "human" && session.control.userId === userId, since: session.control.since },
      takeoverRequest: session.takeoverRequest, createdAt: session.createdAt, pageTitle: session.pageTitle };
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
