import type { RequestHandler } from "express";
import { and, eq } from "drizzle-orm";
import { agents, type Db } from "@paperclipai/db";
import { forbidden } from "../errors.js";
import type { AuthorizationActor } from "../services/authorization.js";
import { assertMainDispatch, mainDispatchExecutionPolicy } from "../services/main-worker-dispatch.js";
import { mainAgentDispatchScope, type MainAgentDispatchScope } from "../services/main-agent-workers.js";

export async function applyMainAgentDispatch(db: Db, identity: { agentId: string; companyId: string }, request: {
  method: string; path: string; body: Record<string, unknown>; actor?: AuthorizationActor;
  onDispatch?: (scope: MainAgentDispatchScope) => void;
}) {
  if (request.method !== "POST") return false;
  const match = request.path.replace(/\/$/, "").match(/^\/companies\/([^/]+)\/issues$/);
  if (!match || match[1] !== identity.companyId) return false;
  const [agent] = await db.select().from(agents).where(and(eq(agents.id, identity.agentId), eq(agents.companyId, identity.companyId))).limit(1);
  const scope = agent ? mainAgentDispatchScope(agent) : null;
  if (!scope) return false;
  const body = request.body;
  const overrides = body.assigneeAdapterOverrides as { workerSelectionId?: unknown } | null | undefined;
  const policyWorker = typeof body.assigneeAgentId === "string" && scope.delegation!.workers.some(worker => worker.agentId === body.assigneeAgentId);
  if (overrides?.workerSelectionId == null && !policyWorker) return false;
  body.projectId ??= scope.projectId;
  await assertMainDispatch(db, scope, body, { actor: request.actor });
  body.executionPolicy = mainDispatchExecutionPolicy(scope, body.executionPolicy, null);
  request.onDispatch?.(scope);
  return true;
}

export function mainAgentDispatchMiddleware(db: Db): RequestHandler {
  return async (req, res, next) => {
    try {
      if (req.actor.type === "agent" && req.actor.agentId && req.actor.companyId) {
        const retainDispatchCheck = (scope: MainAgentDispatchScope) => {
          // Server-only callback: the HTTP create transaction rechecks the admitted policy and workspace.
          res.locals.revalidateWorkerDispatch = (tx: Db, body: Record<string, unknown>) =>
            assertMainDispatch(tx, scope, body, { actor: req.actor });
        };
        if (req.body && typeof req.body === "object") {
          const applied = await applyMainAgentDispatch(db, { agentId: req.actor.agentId, companyId: req.actor.companyId },
            { method: req.method, path: req.path, body: req.body, actor: req.actor, onDispatch: retainDispatchCheck });
          if (req.actor.keyScope?.kind === "session_bridge" && req.method === "POST" && /^\/companies\/[^/]+\/issues\/?$/.test(req.path)
            && req.body.assigneeAgentId && req.body.assigneeAgentId !== req.actor.agentId && !applied)
            throw forbidden("Session bridge dispatch requires an approved worker selection");
        }
      }
      next();
    } catch (error) { next(error); }
  };
}
