import express from "express";
import request from "supertest";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { companyMemberships, instanceUserRoles, issues } from "@paperclipai/db";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const audit = vi.hoisted(() => vi.fn());
vi.mock("../services/activity-log.js", () => ({ logActivity: audit }));
import { TaskBrowser } from "../services/task-browser.js";
import { taskBrowserRoutes } from "../routes/task-browser.js";
import { setupTaskBrowserWebSocketServer } from "../realtime/task-browser-ws.js";
const { WebSocket, WebSocketServer } = createRequire(import.meta.url)("ws") as typeof import("ws");

const issueId = "11111111-1111-4111-8111-111111111111";
const foreignId = "22222222-2222-4222-8222-222222222222";
const scope = { issueId, companyId: "company" };
const owner = { type: "board", source: "session", isInstanceAdmin: true, userId: "owner", companyIds: ["company"] };
let root: string, companion: Server, gateway: Server, browser: TaskBrowser, personalBrowser: TaskBrowser, scopedBrowser: TaskBrowser;
let transport: ReturnType<typeof setupTaskBrowserWebSocketServer>;
let origin: string, admin: boolean, member: boolean, clock: number;
let responseMode: "normal" | "hang" | "malformed" | "error";
let session: Record<string, any> | null;
let listedSessions: Record<string, unknown>[] | null;
let openingError: { status: number; code: string } | null;
let controlError: { status: number; code: string } | null;
let profileChoice: { profile: string | null; label?: string | null; backend?: string; alternate?: { name: string; label: string } };
let holderCompany: string;
let calls: { method: string; path: string; body: unknown }[];
let clients: InstanceType<typeof WebSocket>[];
let upstreamWss: InstanceType<typeof WebSocketServer>;
const autoRelease = vi.fn();
const autoError = vi.fn();
let options: { graceMs: number; audit: typeof autoRelease; onError: typeof autoError };
const db = { select: () => ({ from: (table: unknown) => ({ where: async (condition: SQL) => {
  if (table === issues) {
    const [id, company] = new PgDialect().sqlToQuery(condition).params;
    if (company === undefined) return [{ id, companyId: "company" }];
    return id === foreignId && company === holderCompany ? [{ issueId: id, identifier: "HOM-2", title: "Holder task" }] : [];
  }
  return (table === instanceUserRoles ? admin : table === companyMemberships && member) ? [{ id: "allowed" }] : [];
} }) }) };
function app(actor: Record<string, unknown> = owner, service = browser) {
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { req.actor = actor as typeof req.actor; next(); });
  app.use("/api", taskBrowserRoutes(db as never, service));
  app.use((error: { status?: number; message: string; details?: { code?: string } }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.status ?? 500).json({ error: error.message, code: error.details?.code, details: error.details });
  });
  return app;
}
async function listen(server: Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}
beforeEach(async () => {
  admin = true; member = true; clock = Date.now(); calls = []; clients = []; responseMode = "normal"; audit.mockClear();
  autoRelease.mockReset(); autoError.mockReset();
  options = { graceMs: 80, audit: autoRelease, onError: autoError };
  listedSessions = null; openingError = null; controlError = null; holderCompany = scope.companyId;
  profileChoice = { profile: "assigned-profile" };
  session = { id: "session-1", ...scope, state: "ready", control: { mode: "agent", since: "now" },
    takeoverRequest: { reason: "請登入", at: "now" }, createdAt: "now", pageTitle: "Fixture",
    cdpEndpoint: "private-cdp", profile: "private-profile" };
  root = await mkdtemp(join(tmpdir(), "paperclip-task-browser-"));
  const tokenFile = join(root, "token"); await writeFile(tokenFile, "test-fixture-token");
  companion = createServer(async (req, res) => {
    if (req.headers.authorization !== "Bearer test-fixture-token") { res.writeHead(401).end(); return; }
    let raw = ""; for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method!, path: req.url!, body });
    if (responseMode === "hang") return;
    if (responseMode === "malformed") { res.end("invalid-json"); return; }
    if (responseMode === "error") { res.writeHead(500).end(); return; }
    res.setHeader("Content-Type", "application/json");
    if (req.url!.startsWith("/v1/profiles/personal?")) {
      res.end(JSON.stringify(profileChoice)); return;
    }
    if (req.url!.startsWith("/v1/profiles?")) {
      res.end(JSON.stringify([{ profile: "assigned-profile", chromeProfile: "Default", label: "Fixture user" }])); return;
    }
    if (req.method === "GET" && (req.url!.startsWith("/v1/sessions?") || req.url === "/v1/sessions")) {
      res.end(JSON.stringify(listedSessions ?? (session ? [session] : []))); return;
    }
    if (req.method === "GET" && /^\/v1\/sessions\/[^/]+$/.test(req.url!)) {
      if (!session || req.url !== `/v1/sessions/${session.id}`) { res.writeHead(404).end("{}"); return; }
      res.end(JSON.stringify(session)); return;
    }
    if (req.method === "POST" && req.url === "/v1/sessions") {
      if (openingError) { res.writeHead(openingError.status).end(JSON.stringify({ error: openingError.code })); return; }
      res.end(JSON.stringify({ ...session, ...body, ...(body.policySelect ? { profile: body.desktop ?? profileChoice.profile } : {}) }));
      return;
    }
    if (req.url!.startsWith("/v1/novnc/")) { res.end("export default class RFB {}"); return; }
    if (req.method === "POST" && req.url!.endsWith("/control") && session) {
      if (controlError) { res.writeHead(controlError.status).end(JSON.stringify({ error: controlError.code })); return; }
      session.control = { ...body, since: "later" }; session.takeoverRequest = null;
    }
    if (req.method === "DELETE") { session = null; for (const ws of upstreamWss.clients) ws.close(); }
    res.end(JSON.stringify({ ok: true }));
  });
  upstreamWss = new WebSocketServer({ server: companion });
  upstreamWss.on("connection", (ws, req) => {
    if (req.headers.authorization !== "Bearer test-fixture-token" || !req.url?.endsWith("/vnc?userId=owner")) { ws.close(); return; }
    ws.send(Buffer.from("RFB 003.008\n"));
    ws.on("message", (data, binary) => ws.send(data, { binary }));
  });
  const url = await listen(companion);
  browser = new TaskBrowser({ url, tokenFile }, () => clock, options);
  personalBrowser = new TaskBrowser({ url, tokenFile, personalProfile: "owner-fixture" }, () => clock, options);
  scopedBrowser = new TaskBrowser({ url, tokenFile, personalProfile: "owner-fixture", policyTokenFile: tokenFile }, () => clock, options);
  gateway = createServer();
  transport = setupTaskBrowserWebSocketServer(gateway, db as never, browser, {
    resolveSessionFromHeaders: async headers => headers.get("cookie") === "human=owner" ? { user: { id: "owner" } } as never : null,
    keepaliveMs: 40,
  });
  origin = await listen(gateway);
});
afterEach(async () => {
  vi.restoreAllMocks();
  browser.dispose(); personalBrowser.dispose(); scopedBrowser.dispose();
  for (const client of clients) client.terminate();
  transport.close();
  for (const ws of upstreamWss.clients) ws.terminate();
  upstreamWss.close();
  gateway.closeAllConnections(); companion.closeAllConnections();
  await Promise.all([gateway, companion].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  await rm(root, { recursive: true, force: true });
});
const base = `/api/issues/${issueId}/browser-session`;
function connect(ticket: string, options: { id?: string; headers?: Record<string, string> } = {}) {
  const ws = new WebSocket(`${origin.replace("http:", "ws:")}/api/issues/${options.id ?? issueId}/browser-session/vnc?ticket=${ticket}`,
    { headers: { Origin: origin, Cookie: "human=owner", ...options.headers } });
  clients.push(ws);
  const frames: Buffer[] = []; ws.on("message", data => frames.push(Buffer.from(data as Buffer)));
  const opened = new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  return { ws, frames, opened };
}
const ticket = () => browser.mint(scope, "session-1", "owner").ticket;
const viewerA = "viewer-aaaaaaaaaaaaaaaa", viewerB = "viewer-bbbbbbbbbbbbbbbb";
async function openViewer(viewerId: string) {
  const client = connect(browser.mint(scope, "session-1", "owner", viewerId).ticket);
  await client.opened;
  return client;
}
const take = (viewerId: string) => request(app()).post(`${base}/control`).send({ mode: "human", viewerId });
const release = (lease?: string) => request(app()).post(`${base}/control`).send(lease ? { mode: "agent", lease } : { mode: "agent" });
const posts = () => calls.filter(call => call.method === "POST").map(call => call.body);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

it.each([
  { ...owner, type: "agent", source: "agent_jwt" }, { ...owner, type: "agent", source: "agent_key" },
  { ...owner, source: "board_key" }, { ...owner, source: "local_implicit" },
  { ...owner, isInstanceAdmin: false }, { ...owner, userId: undefined },
  { type: "none" },
])("REST rejects non-human/admin authority before upstream work: %j", async actor => {
  const test = request(app(actor, personalBrowser));
  for (const response of [await test.get(base), await test.post(base).send({}), await test.post(`${base}/viewer-ticket`),
    await test.post(`${base}/control`).send({ mode: "human" }), await test.delete(base),
    await test.get("/api/task-browser/novnc/core/rfb.js")]) expect(response.status).toBe(403);
  expect(calls).toEqual([]);
});
it("requires active membership even for an instance admin", async () => {
  member = false;
  expect((await request(app()).get(base)).status).toBe(403);
  expect((await request(app(owner, personalBrowser)).post(base).send({})).status).toBe(403);
  expect(calls).toEqual([]);
});
it("returns 426 for ordinary HTTP on the WS endpoint and rejects malformed task IDs", async () => {
  expect((await request(app()).get(`${base}/vnc`)).status).toBe(426);
  expect((await request(app()).get("/api/issues/invalid/browser-session")).status).toBe(400);
});
it.each(["starting", "closing", "closed"])("does not mint a viewer for %s sessions", async state => {
  session!.state = state;
  expect((await request(app()).post(`${base}/viewer-ticket`)).status).toBe(state === "closed" ? 404 : 409);
});
it("surfaces invalid payloads, unavailable credentials and failed mutations without retry", async () => {
  responseMode = "malformed";
  expect((await request(app()).get(base)).status).toBe(502);
  responseMode = "normal";
  await writeFile(join(root, "invalid-token"), "");
  const invalid = new TaskBrowser({ url: `http://127.0.0.1:${(companion.address() as { port: number }).port}`, tokenFile: join(root, "invalid-token") });
  expect((await request(app(owner, invalid)).get(base)).status).toBe(503);
  await openViewer(viewerA);
  const originalRequest = browser.request.bind(browser);
  vi.spyOn(browser, "request").mockImplementation((path, init) => {
    if (init?.method === "POST") responseMode = "error";
    return originalRequest(path, init);
  });
  expect((await take(viewerA)).status).toBe(502);
  expect(calls.filter(call => call.method === "POST")).toHaveLength(1);
  expect(audit).not.toHaveBeenCalled();
  // The take outcome is unknown, so its possible human control is scheduled to return; failures are reported.
  await vi.waitFor(() => expect(autoError).toHaveBeenCalled());
});
it("aborts a hung real upstream request while unrelated routes remain responsive", async () => {
  responseMode = "hang";
  const controller = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal);
  const pending = request(app()).get(base).then(response => response);
  await vi.waitFor(() => expect(calls).toHaveLength(1));
  expect((await request(app(owner, new TaskBrowser({}))).get(base)).body.configured).toBe(false);
  controller.abort();
  expect((await pending).status).toBe(502);
});
it("disabled configuration returns configured:false and other endpoints 404", async () => {
  const test = request(app(owner, new TaskBrowser({})));
  expect((await test.get(base)).body).toEqual({ configured: false, session: null, personalProfile: null });
  expect((await test.post(base).send({})).status).toBe(404);
  expect((await request(app()).post(base).send({})).status).toBe(404);
  expect((await test.post(`${base}/viewer-ticket`)).status).toBe(404);
  expect((await test.post(`${base}/control`).send({ mode: "human" })).status).toBe(404);
  expect((await test.delete(base)).status).toBe(404);
  expect((await test.get("/api/task-browser/novnc/core/rfb.js")).status).toBe(404);
});
it("projects a no-store session without private fields, supplies identity and audits controls/close", async () => {
  const test = request(app());
  const status = await test.get(base);
  expect(status.headers["cache-control"]).toBe("no-store");
  expect(status.body.session).toEqual({ id: "session-1", state: "ready", control: { mode: "agent", isMe: false, since: "now" },
    takeoverRequest: { reason: "請登入", at: "now" }, createdAt: "now", pageTitle: "Fixture", profile: "private-profile", consent: false,
    backend: "linux", label: null, backendStatus: null });
  expect((await test.post(`${base}/control`).send({ mode: "human", userId: "evil" })).status).toBe(400);
  expect((await test.post(`${base}/control`).send({ mode: "human" })).status).toBe(400);
  expect((await test.post(`${base}/viewer-ticket`).send({ viewerId: "short" })).status).toBe(400);
  expect((await take(viewerA)).status).toBe(409);
  expect(posts()).toEqual([]);
  await openViewer(viewerA);
  const taken = await take(viewerA);
  expect(taken.status).toBe(200);
  const lease = taken.body.lease as string;
  expect(lease).toMatch(/^[A-Za-z0-9_-]{24}$/);
  expect(posts()).toEqual([{ mode: "human", userId: "owner" }]);
  expect((await test.get(base)).body.session.control).toEqual({ mode: "human", isMe: true, since: "later", lease });
  expect((await request(app({ ...owner, userId: "other" })).get(base)).body.session.control)
    .toEqual({ mode: "human", isMe: false, since: "later" });
  expect((await release("stale-lease-aaaaaaaaaaaa")).body).toEqual({ ok: true, released: false });
  expect((await release()).body).toEqual({ ok: true, released: false });
  expect(posts()).toHaveLength(1);
  expect((await release(lease)).body).toEqual({ ok: true, released: true });
  expect(posts().at(-1)).toEqual({ mode: "agent" });
  expect((await release(lease)).body).toEqual({ ok: true, released: false });
  const minted = (await test.post(`${base}/viewer-ticket`)).body;
  expect(minted.ticket).toHaveLength(43);
  expect((await test.delete(base)).status).toBe(200);
  expect(browser.consume(minted.ticket, scope, "owner")).toBe(null);
  expect(audit.mock.calls.map(args => args[1].action)).toEqual(["task_browser.takeover", "task_browser.release", "task_browser.close"]);
});
it("refuses another human's control and, without a lease, releases only this user's unbound control", async () => {
  await openViewer(viewerA);
  session!.control = { mode: "human", userId: "other", since: "x" };
  expect((await take(viewerA)).status).toBe(409);
  expect((await release()).body).toEqual({ ok: true, released: false });
  session!.control = { mode: "human", userId: "owner", since: "x" };
  expect((await release()).body).toEqual({ ok: true, released: true });
  expect(posts()).toEqual([{ mode: "agent" }]);
  const { lease } = (await take(viewerA)).body;
  expect((await release()).body).toEqual({ ok: true, released: false });
  expect(session!.control).toMatchObject({ mode: "human", userId: "owner" });
  expect((await release(lease)).body.released).toBe(true);
});
it.each([
  ["tiny11_agent_active", 409, "Agent 正在操作 Tiny11 Chrome，請等它完成後再點一次畫面。"],
  ["tiny11_lock_busy", 409, "Tiny11 Chrome 正由其他入口（桌面或本機工具）使用，現在無法接手。"],
  ["tiny11_unavailable", 503, "Tiny11 Chrome 目前離線（VM 或接手服務未執行），不會改用其他瀏覽器。"],
])("returns the companion's %s refusal without granting control", async (code, status, error) => {
  session = { ...session, profile: "tiny11", backend: "tiny11", consent: true };
  await openViewer(viewerA);
  controlError = { code, status };
  const result = await take(viewerA);
  expect(result.status).toBe(status);
  expect(result.body).toEqual({ error, code, details: { code } });
  expect(posts()).toEqual([{ mode: "human", userId: "owner" }]);
  expect(session!.control.mode).toBe("agent");
  expect(audit).not.toHaveBeenCalled();
});

it("returns control to the agent when the controlling viewer stays disconnected for the grace period", async () => {
  const viewer = await openViewer(viewerA);
  const { lease } = (await take(viewerA)).body;
  viewer.ws.close();
  await vi.waitFor(() => expect(session!.control.mode).toBe("agent"));
  expect(autoRelease).toHaveBeenCalledWith({ scope, sessionId: "session-1", reason: "viewer_disconnected" });
  expect((await release(lease)).body.released).toBe(false);
  expect((await take(viewerA)).status).toBe(409);
  expect(audit.mock.calls.map(args => args[1].action)).toEqual(["task_browser.takeover"]);
});
it("keeps control while another connection of the viewer stays open or the viewer reconnects in time", async () => {
  options.graceMs = 400;
  const first = await openViewer(viewerA);
  const second = await openViewer(viewerA);
  await vi.waitFor(() => expect(upstreamWss.clients.size).toBe(2));
  expect((await take(viewerA)).status).toBe(200);
  first.ws.close();
  await vi.waitFor(() => expect(upstreamWss.clients.size).toBe(1));
  second.ws.close();
  await vi.waitFor(() => expect(upstreamWss.clients.size).toBe(0));
  await openViewer(viewerA);
  await sleep(600);
  expect(session!.control).toMatchObject({ mode: "human", userId: "owner" });
  expect(autoRelease).not.toHaveBeenCalled();
});
it("moves control between this user's viewers; the earlier viewer's late release or disconnect does nothing", async () => {
  options.graceMs = 300;
  const first = await openViewer(viewerA);
  await openViewer(viewerB);
  await vi.waitFor(() => expect(upstreamWss.clients.size).toBe(2));
  const a = (await take(viewerA)).body.lease as string;
  first.ws.close();
  await vi.waitFor(() => expect(upstreamWss.clients.size).toBe(1));
  const b = (await take(viewerB)).body.lease as string;
  expect(b).not.toBe(a);
  expect((await request(app()).get(base)).body.session.control.lease).toBe(b);
  expect((await release(a)).body).toEqual({ ok: true, released: false });
  await sleep(450);
  expect(session!.control).toMatchObject({ mode: "human", userId: "owner" });
  expect(autoRelease).not.toHaveBeenCalled();
});
it("returns unbound human control to the agent after the grace period (status read and startup sweep)", async () => {
  session!.control = { mode: "human", userId: "owner", since: "x" };
  await request(app()).get(base);
  await vi.waitFor(() => expect(session!.control.mode).toBe("agent"));
  expect(autoRelease).toHaveBeenCalledWith({ scope, sessionId: "session-1", reason: "unbound_control" });
  session!.control = { mode: "human", userId: "owner", since: "y" };
  await browser.sweep();
  expect(calls.some(call => call.method === "GET" && call.path === "/v1/sessions")).toBe(true);
  await vi.waitFor(() => expect(autoRelease).toHaveBeenCalledTimes(2));
  expect(session!.control.mode).toBe("agent");
});
it("a take binds unbound human control and cancels its pending return", async () => {
  options.graceMs = 300;
  session!.control = { mode: "human", userId: "owner", since: "x" };
  await request(app()).get(base);
  await openViewer(viewerA);
  expect((await take(viewerA)).status).toBe(200);
  await sleep(450);
  expect(session!.control).toMatchObject({ mode: "human", userId: "owner" });
  expect(autoRelease).not.toHaveBeenCalled();
});
it.each(["companyId", "issueId"])("treats a mismatched %s as no session", async field => {
  session![field] = "foreign";
  expect((await request(app()).get(base)).body).toEqual({ configured: true, session: null, personalProfile: null });
  expect((await request(app()).post(`${base}/viewer-ticket`)).status).toBe(404);
});
it("only proxies allowlisted noVNC module paths", async () => {
  const test = request(app());
  expect((await test.get("/api/task-browser/novnc/core/rfb.js")).headers["content-type"]).toContain("javascript");
  expect((await test.get("/api/task-browser/novnc/private/token.js")).status).toBe(404);
  expect((await test.get("/api/task-browser/novnc/core/%2e%2e/token.js")).status).toBe(404);
});
it("opens the configured consent profile with a cold-start deadline and audits the human", async () => {
  const test = request(app(owner, personalBrowser));
  const timeout = vi.spyOn(AbortSignal, "timeout");
  expect((await test.post(base).send({ profile: "different" })).status).toBe(400);
  expect(calls).toEqual([]);
  const opened = await test.post(base).send({});
  expect(opened.status).toBe(200);
  expect(opened.body).toMatchObject({
    configured: true,
    session: { profile: "owner-fixture", consent: true, control: { mode: "agent", isMe: false } },
    personalProfile: { name: "owner-fixture", backend: "linux", label: "Linux Chrome", holder: null },
  });
  expect(opened.body.session).not.toHaveProperty("cdpEndpoint");
  expect(timeout).toHaveBeenCalledWith(45_000);
  expect(calls).toEqual([{ method: "POST", path: "/v1/sessions", body: { ...scope, profile: "owner-fixture", consent: true } }]);
  expect(audit).toHaveBeenCalledExactlyOnceWith(db, {
    companyId: scope.companyId, actorType: "user", actorId: "owner", action: "task_browser.open",
    entityType: "issue", entityId: issueId, details: { sessionId: "session-1" },
  });
});

it("uses the companion's task policy for explicit opens and board-only company discovery", async () => {
  const api = request(app(owner, scopedBrowser));
  const available = await api.post(base).send({});
  expect(available.status).toBe(200);
  expect(available.body).toMatchObject({ session: { profile: "assigned-profile", consent: true }, personalProfile: { name: "assigned-profile" } });
  expect(posts()).toEqual([{ ...scope, policySelect: true, consent: true }]);
  session = null;
  expect((await api.get(base)).body.personalProfile).toEqual({ name: "assigned-profile", backend: "linux", label: "Linux Chrome", holder: null });

  const companyId = "33333333-3333-4333-8333-333333333333";
  const url = `/api/companies/${companyId}/task-browser/profiles`;
  expect((await api.get(url)).status).toBe(403);
  expect((await request(app({ type: "agent", companyId, agentId: issueId }, scopedBrowser)).get(url)).status).toBe(403);
  const editor = request(app({ ...owner, companyIds: [companyId] }, scopedBrowser));
  expect((await editor.get(url)).body).toEqual({ profiles: [{ profile: "assigned-profile", chromeProfile: "Default", label: "Fixture user" }] });
});

it("passes only an offered personal desktop with the signed-in identity", async () => {
  const api = request(app(owner, scopedBrowser));
  const alternate = { name: "office-vm", label: "Office VM" };
  profileChoice = { profile: "office-pc", label: "Office PC", backend: "tiny11", alternate };
  listedSessions = [];
  expect((await api.get(base)).body.personalProfile.alternate).toEqual(alternate);
  expect(calls.some(c => c.path.startsWith("/v1/profiles/personal?") && c.path.includes("userId=owner"))).toBe(true);
  expect((await api.post(base).send({ desktop: "unknown" })).status).toBe(403);
  expect((await api.post(base).send({ desktop: alternate.name, userId: "owner" })).status).toBe(400);
  expect(posts()).toEqual([]);
  session = { ...session, backend: "tiny11", label: alternate.label };
  const response = await api.post(base).send({ desktop: alternate.name });
  expect(response.status).toBe(200);
  expect(response.body.personalProfile.name).toBe(alternate.name);
  expect(posts()).toEqual([{ ...scope, policySelect: true, consent: true, userId: "owner", desktop: alternate.name }]);
  delete profileChoice.alternate;
  expect((await api.post(base).send({ desktop: alternate.name })).status).toBe(403);
  expect(posts()).toHaveLength(1);
});

it("projects the Tiny11 choice and the company-scoped holder or newly opened session", async () => {
  const api = request(app(owner, scopedBrowser));
  profileChoice = { profile: "tiny11", backend: "tiny11", label: "Tiny11 Chrome (fixture)" };
  const backend = { backend: "tiny11", label: "Tiny11 Chrome", backendStatus: { state: "online", holder: "external" } };
  listedSessions = [{ ...session, ...backend, profile: "tiny11", consent: true, issueId: foreignId }];
  const available = await api.get(base);
  expect(available.status).toBe(200);
  expect(available.body.personalProfile).toEqual({
    name: "tiny11", backend: "tiny11", label: profileChoice.label,
    holder: { issueId: foreignId, identifier: "HOM-2", title: "Holder task", state: "ready", ...backend },
  });
  holderCompany = "foreign";
  expect((await api.get(base)).body.personalProfile.holder).toBeNull();
  listedSessions = null;
  session = { ...session, ...backend, profile: "tiny11", consent: true };
  const opened = await api.post(base).send({});
  expect(opened.status).toBe(200);
  const personalProfile = { name: "tiny11", backend: "tiny11", label: backend.label, holder: null };
  expect(opened.body).toMatchObject({ session: backend, personalProfile });
  expect((await api.get(base)).body).toMatchObject({ session: backend, personalProfile });
});

it("keeps the existing Linux consent session selected until it ends", async () => {
  const api = request(app(owner, scopedBrowser));
  profileChoice = { profile: "tiny11", backend: "tiny11", label: "Tiny11 Chrome" };
  session = { ...session, profile: "owner-chrome", consent: true };
  expect((await api.get(base)).body.personalProfile).toEqual({
    name: "owner-chrome", backend: "linux", label: "Linux Chrome", holder: null,
  });
  expect(calls.map(call => call.path)).toEqual([`/v1/sessions?issueId=${issueId}&companyId=company&userId=owner`]);
  session = null;
  expect((await api.get(base)).body.personalProfile).toEqual({
    name: "tiny11", backend: "tiny11", label: "Tiny11 Chrome", holder: null,
  });
});

it.each([
  ["session_mode_conflict", 409, 409], ["automation_profile", 409, 409], ["consent_profile", 409, 409],
  ["session_limit", 429, 429], ["service_stopping", 503, 503], ["tiny11_unavailable", 503, 503], ["forbidden_role", 403, 502],
])("reports companion open error %s and never retries", async (code, upstreamStatus, expectedStatus) => {
  openingError = { status: upstreamStatus, code };
  const result = await request(app(owner, personalBrowser)).post(base).send({});
  expect(result.status).toBe(expectedStatus);
  expect(result.body.code).toBe(code);
  if (code === "forbidden_role") expect(result.body.error).toContain("尚未支援從 Paperclip 開啟");
  expect(calls).toHaveLength(1);
  expect(audit).not.toHaveBeenCalled();
});

it("reports the other holder only when both the companion and database match the company", async () => {
  const test = request(app(owner, personalBrowser));
  const holder = { issueId: foreignId, identifier: "HOM-2", title: "Holder task", state: "ready", backend: "linux", label: null, backendStatus: null };
  const upstreamHolder = { ...session, issueId: foreignId, companyId: scope.companyId, profile: "owner-fixture", consent: true };
  listedSessions = [upstreamHolder];
  expect((await test.get(base)).body.personalProfile).toEqual({ name: "owner-fixture", backend: "linux", label: "Linux Chrome", holder });
  expect(calls.map(call => call.path)).toEqual([
    `/v1/sessions?issueId=${issueId}&companyId=company`, "/v1/sessions?companyId=company&profile=owner-fixture",
  ]);
  openingError = { status: 409, code: "profile_in_use" };
  const conflict = await test.post(base).send({});
  expect(conflict.status).toBe(409);
  expect(conflict.body.details).toEqual({ code: "profile_in_use", holder });
  holderCompany = "foreign";
  expect((await test.get(base)).body.personalProfile.holder).toBeNull();
  holderCompany = scope.companyId;
  listedSessions = [{ ...upstreamHolder, companyId: "foreign" }];
  expect((await test.post(base).send({})).body.details.holder).toBeNull();
  listedSessions = [{ ...upstreamHolder, issueId }];
  calls.length = 0;
  expect((await test.get(base)).body.personalProfile.holder).toBeNull();
  expect(calls).toHaveLength(1);
  expect(audit).not.toHaveBeenCalled();
});

it("validates the configured personal profile name", () => {
  expect(() => new TaskBrowser({ personalProfile: "Owner/Chrome" })).toThrow("PAPERCLIP_TASK_BROWSER_PERSONAL_PROFILE");
});
it.each([{ Origin: "https://evil.invalid" }, { Origin: "" }, { Cookie: "" }, { Authorization: "Bearer agent" }] as Record<string, string>[])("WS rejects untrusted Origin/identity: %j", async headers => {
  await expect(connect(ticket(), { headers }).opened).rejects.toThrow("403");
});
it("WS rechecks current admin and active company membership", async () => {
  admin = false; await expect(connect(ticket()).opened).rejects.toThrow("403");
  admin = true; member = false; await expect(connect(ticket()).opened).rejects.toThrow("403");
});
it("refuses cross-task, wrong-user, expired and reused tickets", async () => {
  await expect(connect(ticket(), { id: foreignId }).opened).rejects.toThrow("403");
  await expect(connect(browser.mint(scope, "session-1", "other").ticket).opened).rejects.toThrow("403");
  const expired = ticket(); clock += 60_000;
  await expect(connect(expired).opened).rejects.toThrow("403");
  const once = ticket(); const first = connect(once); await first.opened;
  await expect(connect(once).opened).rejects.toThrow("403");
});
it.each(["closed", "replaced", "company"])("refuses a ticket after session is %s", async state => {
  const minted = ticket();
  if (state === "closed") session = null;
  else if (state === "replaced") session!.id = "session-2";
  else session!.companyId = "foreign";
  await expect(connect(minted).opened).rejects.toThrow("403");
});
it("proxies binary data, pings idle viewers and closes both peers", async () => {
  const client = connect(ticket()); await client.opened;
  await vi.waitFor(() => expect(client.frames[0]?.toString()).toBe("RFB 003.008\n"));
  let pings = 0; client.ws.on("ping", () => { pings++; });
  client.ws.send(Buffer.from([0, 1, 2, 255]));
  await vi.waitFor(() => expect(client.frames[1]).toEqual(Buffer.from([0, 1, 2, 255])));
  await vi.waitFor(() => expect(pings).toBeGreaterThan(1));
  client.ws.close();
  await vi.waitFor(() => expect(upstreamWss.clients.size).toBe(0));
});
it("disconnects a live viewer when the companion session closes", async () => {
  const client = connect(ticket()); await client.opened;
  await vi.waitFor(() => expect(upstreamWss.clients.size).toBe(1));
  expect((await request(app()).delete(base)).status).toBe(200);
  await vi.waitFor(() => expect(client.ws.readyState).toBe(WebSocket.CLOSED));
});
it("gateway shutdown disconnects both peers and is idempotent", async () => {
  const client = connect(ticket()); await client.opened;
  await vi.waitFor(() => expect(upstreamWss.clients.size).toBe(1));
  transport.close(); transport.close();
  await vi.waitFor(() => expect(upstreamWss.clients.size).toBe(0));
  expect(client.ws.readyState).toBe(WebSocket.CLOSED);
});
