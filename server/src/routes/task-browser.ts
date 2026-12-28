import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { taskBrowserControlSchema, taskBrowserOpenSchema, taskBrowserProfileAuthorizationSchema, taskBrowserViewerTicketRequestSchema } from "@paperclipai/shared";
import { z } from "zod";
import { badRequest, forbidden, HttpError, notFound } from "../errors.js";
import { assertBoard, assertCompanyAccess, assertInstanceAdmin } from "./authz.js";
import { requireTaskBrowserAgentRun, taskBrowserHolderIssue, taskBrowserIssue, taskBrowserMember, taskBrowserProfilePolicy } from "../services/task-browser-access.js";
import { taskBrowserPersonalProfile, type BrowserScope, type TaskBrowser } from "../services/task-browser.js";
import { logActivity } from "../services/activity-log.js";

export function taskBrowserRoutes(db: Db, browser: TaskBrowser) {
  const router = Router();
  router.post("/issues/:id/task-browser-profile-authorization", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!browser.scopedProfiles) throw notFound("Task browser agent profile policy is not configured");
    if (req.actor.type !== "agent" || req.actor.source !== "agent_jwt" || !req.actor.companyId) {
      throw forbidden("A signed agent run is required");
    }
    const { id } = req.params;
    const parsed = taskBrowserProfileAuthorizationSchema.safeParse(req.body);
    if (!z.string().uuid().safeParse(id).success || !parsed.success) throw badRequest("Expected a task UUID and browser challenge");
    const scope = { issueId: id, companyId: req.actor.companyId };
    assertCompanyAccess(req, scope.companyId);
    const row = await taskBrowserProfilePolicy(db, scope);
    if (!row) throw notFound("Task browser policy not found");
    const token = (req.get("authorization") ?? "").replace(/^Bearer /i, "");
    const binding = await requireTaskBrowserAgentRun(db, scope, row.agentId, token);
    await browser.authorizeProfileClient(scope, parsed.data.challenge, token);
    await logActivity(db, { companyId: scope.companyId, actorType: "agent", actorId: binding.agentId,
      agentId: binding.agentId, runId: binding.runId, action: "task_browser.profile_client_bound", entityType: "issue", entityId: id });
    res.json({ authorized: true });
  });
  router.get("/companies/:companyId/task-browser/profiles", async (req, res) => {
    res.set("Cache-Control", "no-store");
    assertBoard(req);
    const { companyId } = req.params;
    if (!z.string().uuid().safeParse(companyId).success) throw badRequest("Expected company UUID");
    assertCompanyAccess(req, companyId);
    res.json(browser.scopedProfiles ? { profiles: await browser.profileChoices(companyId) } : null);
  });
  async function getHolder(scope: BrowserScope, profile: string) {
    const session = await browser.personalProfileHolder(scope, profile);
    if (!session || !z.string().uuid().safeParse(session.issueId).success) return null;
    const issue = await taskBrowserHolderIssue(db, session.issueId, scope.companyId);
    const { state, backend, label, backendStatus } = session;
    return issue ? { ...issue, state, backend, label, backendStatus } : null;
  }
  router.use(["/issues/:id/browser-session", "/task-browser/novnc"], async (req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    if (req.actor.type !== "board" || req.actor.source !== "session" || !req.actor.userId) throw forbidden("A signed-in human administrator is required");
    assertInstanceAdmin(req);
    if (req.params.id) {
      if (!z.string().uuid().safeParse(req.params.id).success) throw badRequest("Expected task UUID");
      const issue = await taskBrowserIssue(db, req.params.id as string);
      if (!issue) throw notFound("Issue not found");
      assertCompanyAccess(req, issue.companyId);
      if (!await taskBrowserMember(db, req.actor.userId, issue.companyId)) throw forbidden("Active company membership is required");
      res.locals.browserScope = { issueId: issue.id, companyId: issue.companyId };
    }
    next();
  });
  router.get("/issues/:id/browser-session", async (req, res) => {
    if (!browser.configured) { res.json({ configured: false, session: null, personalProfile: null }); return; }
    const scope = res.locals.browserScope;
    const session = await browser.session(scope, req.actor.userId!);
    if (session) browser.observe(session);
    const sessionProfile = session?.consent && session.profile
      ? { ...taskBrowserPersonalProfile(session.profile, session.backend, session.label), alternate: session.alternate } : null;
    const profile = session && browser.scopedProfiles ? sessionProfile
      : sessionProfile && sessionProfile.name === browser.personalProfile ? sessionProfile
      : await browser.resolvePersonalProfile(scope, req.actor.userId!);
    res.json({
      configured: true,
      session: session ? browser.publicSession(session, req.actor.userId!) : null,
      personalProfile: profile ? { ...profile, holder: session?.profile === profile.name ? null : await getHolder(scope, profile.name) } : null,
    });
  });
  router.post("/issues/:id/browser-session", async (req, res) => {
    const parsed = taskBrowserOpenSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest("Expected an optional personal desktop selection");
    const scope = res.locals.browserScope;
    const session = await browser.openPersonalProfile(scope, req.actor.userId!, parsed.data.desktop).catch(async (error: unknown) => {
      const details = error instanceof HttpError ? error.details as { code?: string; profile?: string } | undefined : undefined;
      if (error instanceof HttpError && details?.code === "profile_in_use") {
        const profile = details.profile ?? browser.personalProfile;
        throw new HttpError(error.status, error.message, { code: "profile_in_use", holder: profile ? await getHolder(scope, profile) : null });
      }
      throw error;
    });
    browser.observe(session);
    await logActivity(db, { companyId: scope.companyId, actorType: "user", actorId: req.actor.userId!,
      action: "task_browser.open", entityType: "issue", entityId: scope.issueId, details: { sessionId: session.id } });
    res.json({ configured: true, session: browser.publicSession(session, req.actor.userId!),
      personalProfile: { ...taskBrowserPersonalProfile(session.profile, session.backend, session.label), alternate: session.alternate, holder: null } });
  });
  router.post("/issues/:id/browser-session/viewer-ticket", async (req, res) => {
    const parsed = taskBrowserViewerTicketRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw badRequest("Expected an optional viewerId");
    const scope = res.locals.browserScope;
    const session = await browser.readySession(scope);
    res.json(browser.mint(scope, session.id, req.actor.userId!, parsed.data.viewerId));
  });
  router.get("/issues/:id/browser-session/vnc", (_req, res) => {
    browser.requireConfigured();
    res.status(426).set("Upgrade", "websocket").json({ error: "WebSocket upgrade required" });
  });
  router.post("/issues/:id/browser-session/control", async (req, res) => {
    browser.requireConfigured();
    const parsed = taskBrowserControlSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest("Expected mode human with viewerId, or mode agent with an optional lease");
    const scope = res.locals.browserScope;
    const userId = req.actor.userId!;
    const audit = (action: string, sessionId: string) => logActivity(db, { companyId: scope.companyId, actorType: "user",
      actorId: userId, action, entityType: "issue", entityId: scope.issueId, details: { sessionId } });
    if (parsed.data.mode === "human") {
      const { sessionId, lease } = await browser.take(scope, userId, parsed.data.viewerId);
      await audit("task_browser.takeover", sessionId);
      res.json({ ok: true, lease });
      return;
    }
    const result = await browser.release(scope, userId, parsed.data.lease);
    if (result.released) await audit("task_browser.release", result.sessionId);
    res.json({ ok: true, released: result.released });
  });
  router.delete("/issues/:id/browser-session", async (req, res) => {
    const scope = res.locals.browserScope;
    browser.requireConfigured();
    const session = await browser.session(scope);
    if (!session) throw notFound("Browser session not found");
    const response = await browser.request(`/v1/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" });
    await response.body?.cancel();
    browser.invalidate(scope.issueId);
    await logActivity(db, { companyId: scope.companyId, actorType: "user", actorId: req.actor.userId!,
      action: "task_browser.close", entityType: "issue", entityId: scope.issueId, details: { sessionId: session.id } });
    res.json({ ok: true });
  });
  router.get("/task-browser/novnc/*path", async (req, res) => {
    browser.requireConfigured();
    const path = Array.isArray(req.params.path) ? req.params.path.join("/") : req.params.path as string;
    if (!/^(core|vendor)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(js|css)$/.test(path) || path.includes("..")) throw notFound();
    const response = await browser.request(`/v1/novnc/${path}`);
    res.type(path.endsWith(".js") ? "application/javascript" : "text/css");
    res.set("X-Content-Type-Options", "nosniff");
    res.send(Buffer.from(await response.arrayBuffer()));
  });
  return router;
}
