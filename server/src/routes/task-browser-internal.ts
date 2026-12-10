import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { taskBrowserAgentProfilesSchema } from "@paperclipai/shared";
import { z } from "zod";
import { badRequest, HttpError, notFound, unauthorized } from "../errors.js";
import { requireTaskBrowserAgentRun, taskBrowserProfilePolicy } from "../services/task-browser-access.js";

async function policyCredential(path: string) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o600) throw new Error();
      const buffer = Buffer.alloc(258);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const token = buffer.subarray(0, bytesRead).toString("utf8").trim();
      if (bytesRead >= buffer.length || !/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new Error();
      return Buffer.from(`Bearer ${token}`);
    } finally { await file.close(); }
  } catch { throw new HttpError(503, "Task browser policy credential is unavailable or invalid"); }
}

export function taskBrowserInternalRoutes(db: Db, tokenFile: string) {
  const router = Router();
  router.get("/api/internal/task-browser/profile-policy", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const expected = await policyCredential(tokenFile);
    const actual = Buffer.from(req.get("authorization") ?? "");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw unauthorized();
    const parsed = z.object({ issueId: z.string().uuid(), companyId: z.string().uuid(),
      actor: z.enum(["agent", "paperclip"]) }).strict().safeParse(req.query);
    if (!parsed.success) throw badRequest("Expected a task UUID, company UUID and browser actor");
    const { actor, ...scope } = parsed.data;

    const row = await taskBrowserProfilePolicy(db, scope);
    if (!row) throw notFound("Task browser policy not found");
    if (actor === "agent") {
      await requireTaskBrowserAgentRun(db, scope, row.agentId, req.get("x-paperclip-source-run-token") ?? "");
    }
    // The companion owns the non-secret host defaults. Null instructs it to resolve them.
    if (!row.hasPolicy) {
      res.json({ profiles: row.agentId === null ? [] : null });
      return;
    }
    const policy = taskBrowserAgentProfilesSchema.safeParse(row.profiles);
    if (!policy.success) throw new HttpError(503, "Invalid saved task browser profile policy");
    res.json({ profiles: policy.data });
  });
  return router;
}
