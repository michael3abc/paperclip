import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { taskBrowserControlSchema } from "@paperclipai/shared";
import { z } from "zod";
import { badRequest, forbidden, notFound } from "../errors.js";
import { assertCompanyAccess, assertInstanceAdmin } from "./authz.js";
import { taskBrowserIssue, taskBrowserMember } from "../services/task-browser-access.js";
import type { TaskBrowser } from "../services/task-browser.js";
import { logActivity } from "../services/activity-log.js";

export function taskBrowserRoutes(db: Db, browser: TaskBrowser) {
  const router = Router();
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
    if (!browser.configured) { res.json({ configured: false, session: null }); return; }
    const session = await browser.session(res.locals.browserScope);
    res.json({ configured: true, session: session ? browser.publicSession(session, req.actor.userId!) : null });
  });
  router.post("/issues/:id/browser-session/viewer-ticket", async (req, res) => {
    const scope = res.locals.browserScope;
    const session = await browser.readySession(scope);
    res.json(browser.mint(scope, session.id, req.actor.userId!));
  });
  router.get("/issues/:id/browser-session/vnc", (_req, res) => {
    browser.requireConfigured();
    res.status(426).set("Upgrade", "websocket").json({ error: "WebSocket upgrade required" });
  });
  router.post("/issues/:id/browser-session/control", async (req, res) => {
    browser.requireConfigured();
    const parsed = taskBrowserControlSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest("Expected mode human or agent");
    const scope = res.locals.browserScope;
    const session = await browser.readySession(scope);
    const response = await browser.request(`/v1/sessions/${encodeURIComponent(session.id)}/control`, {
      method: "POST", body: JSON.stringify({ mode: parsed.data.mode, userId: req.actor.userId! }) });
    await response.body?.cancel();
    await logActivity(db, { companyId: scope.companyId, actorType: "user", actorId: req.actor.userId!,
      action: parsed.data.mode === "human" ? "task_browser.takeover" : "task_browser.release",
      entityType: "issue", entityId: scope.issueId, details: { sessionId: session.id } });
    res.json({ ok: true });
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
