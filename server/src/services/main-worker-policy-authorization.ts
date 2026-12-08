import { and, eq } from "drizzle-orm";
import { agents, type Db } from "@paperclipai/db";
import { forbidden, unprocessable } from "../errors.js";
import { holdsMainWorkersPermission } from "../lib/agent-main-workers-permission.js";
import type { AuthorizationActor } from "./authorization.js";
import { resolveInstructionActor } from "./agent-instruction-authorization.js";
import { mainAgentProjectId } from "./main-agent-workers.js";

type Connection = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/** This grant authorizes only the coupled worker-policy/document save. */
export async function authorizeMainWorkerPolicySave(db: Connection, actor: AuthorizationActor,
  target: Pick<typeof agents.$inferSelect, "id" | "companyId" | "adapterType" | "adapterConfig" | "runtimeConfig">) {
  if (actor.type !== "agent" || !actor.agentId || actor.companyId !== target.companyId) {
    throw forbidden("Main worker settings require a same-company agent with the board-granted permission", { code: "MAIN_WORKERS_PERMISSION_REQUIRED" });
  }
  const [editor] = await db.select().from(agents).where(and(eq(agents.id, actor.agentId), eq(agents.companyId, target.companyId)));
  if (!editor || ["paused", "terminated", "pending_approval"].includes(editor.status) || !holdsMainWorkersPermission(editor.permissions)) {
    throw forbidden("Only an Owner or an available agent granted canConfigureMainWorkers can change main worker settings", { code: "MAIN_WORKERS_PERMISSION_REQUIRED" });
  }
  if (!mainAgentProjectId(target)) throw unprocessable("Worker policy belongs to a project main agent");
  return resolveInstructionActor(db, actor);
}
