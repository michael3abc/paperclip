import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { taskBrowserControlSchema, taskBrowserOpenSchema, taskBrowserViewerTicketRequestSchema } from "@paperclipai/shared";
import { z } from "zod";
import { badRequest, forbidden, HttpError, notFound } from "../errors.js";
import { assertCompanyAccess, assertInstanceAdmin } from "./authz.js";
import { taskBrowserHolderIssue, taskBrowserIssue, taskBrowserMember } from "../services/task-browser-access.js";
import type { BrowserScope, TaskBrowser } from "../services/task-browser.js";
import { logActivity } from "../services/activity-log.js";

export function taskBrowserRoutes(db: Db, browser: TaskBrowser) {
  const router = Router();
  async function getHolder(scope: BrowserScope, profile: string) {
    const session = await browser.personalProfileHolder(scope, profile);
    if (!session || !z.string().uuid().safeParse(session.issueId).success) return null;
    const issue = await taskBrowserHolderIssue(db, session.issueId, scope.companyId);
    return issue ? { ...issue, state: session.state } : null;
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
    const session = await browser.session(scope);
    if (session) browser.observe(session);
    const name = browser.personalProfile;
    res.json({
      configured: true,
      session: session ? browser.publicSession(session, req.actor.userId!) : null,
      personalProfile: name ? { name, holder: session?.profile === name ? null : await getHolder(scope, name) } : null,
    });
  });
  router.post("/issues/:id/browser-session", async (req, res) => {
    const name = browser.personalProfile;
    if (!name) throw notFound("Linux Chrome is not configured");
    if (!taskBrowserOpenSchema.safeParse(req.body).success) throw badRequest("Expected an empty JSON object");
    const scope = res.locals.browserScope;
    const session = await browser.openPersonalProfile(scope).catch(async (error: unknown) => {
      if (error instanceof HttpError && (error.details as { code?: string } | undefined)?.code === "profile_in_use") {
        throw new HttpError(error.status, error.message, { code: "profile_in_use", holder: await getHolder(scope, name) });
      }
      throw error;
    });
    browser.observe(session);
    await logActivity(db, { companyId: scope.companyId, actorType: "user", actorId: req.actor.userId!,
      action: "task_browser.open", entityType: "issue", entityId: scope.issueId, details: { sessionId: session.id } });
    res.json({ configured: true, session: browser.publicSession(session, req.actor.userId!), personalProfile: { name, holder: null } });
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
