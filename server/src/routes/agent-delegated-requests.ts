import type { Request, Router } from "express";
import type { Db } from "@paperclipai/db";
import { z } from "zod";
import { escalateDelegatedRequestSchema } from "@paperclipai/shared";
import { forbidden } from "../errors.js";
import { assertCompanyAccess } from "./authz.js";
import { escalateDelegatedRequest, getDelegatedRequest, listDelegatedRequests } from "../services/delegated-requests.js";

const requestParams = z.object({ kind: z.enum(["interaction", "approval"]), requestId: z.string().uuid() });
const escalateBody = escalateDelegatedRequestSchema.omit({ kind: true, requestId: true, runId: true });

export function registerAgentDelegatedRequestRoutes(router: Router, db: Db) {
  function actor(req: Request) {
    if (req.actor.type !== "agent" || !req.actor.agentId || !req.actor.companyId || !req.actor.runId)
      throw forbidden("A current running agent turn is required to decide");
    assertCompanyAccess(req, req.actor.companyId);
    return { companyId: req.actor.companyId, agentId: req.actor.agentId, runId: req.actor.runId };
  }
  router.get("/agents/me/delegated-requests", async (req, res) => {
    res.json(await listDelegatedRequests(db, actor(req)));
  });
  router.get("/agents/me/delegated-requests/:kind/:requestId", async (req, res) => {
    const caller = actor(req);
    const { kind, requestId } = requestParams.parse(req.params);
    res.json(await getDelegatedRequest(db, caller, kind, requestId));
  });
  router.post("/agents/me/delegated-requests/:kind/:requestId/escalate", async (req, res) => {
    const caller = actor(req);
    const params = requestParams.parse(req.params);
    // Identity comes exclusively from authentication; path owns kind/id.
    const body = escalateBody.parse(req.body);
    res.json(await escalateDelegatedRequest(db, caller, { ...params, ...body }));
  });
}
