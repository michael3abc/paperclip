import { z } from "zod";
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  agents,
  authUsers,
  companies,
  instanceUserRoles,
  collaboratorSeats,
  companyMemberships,
  type Db,
} from "@paperclipai/db";
import { type CollaboratorAgent, pmWorkerPolicySchema } from "@paperclipai/shared";
import { forbidden, unprocessable } from "../../errors.js";
import { agentHost, bridgeWorkerProvider } from "../pm-worker-options.js";
import { bridgeWorkerSupportsHost } from "../bridge-worker-routing.js";
import { isMainAgent } from "../main-agent-workers.js";

// Only the deployment operator can map an existing selector to an exact native
// subscription model. Never send a family selector to the shared Bridge.
const models = z.record(z.string(), z.string().regex(/^(gpt-|claude-)[a-zA-Z0-9.-]+$/));
export const policySchema = z
  .object({
    companyId: z.string().uuid(),
    image: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    network: z.string().regex(/^collaborator-[a-z0-9-]+$/),
    openai: z.array(z.string().min(1)),
    anthropic: z.array(z.string().min(1)),
    models,
    instructions: z.record(z.string().uuid(), z.string().trim().min(1).max(16000)),
  })
  .strict();
export type Policy = z.infer<typeof policySchema>;
export type Member = { companyId: string; userId: string; email: string };
export type Target = CollaboratorAgent & { model: string; instructions: string };

export function configuredPolicy(companyId: string): Policy | null {
  const raw = process.env.PAPERCLIP_COLLABORATOR_POLICY;
  if (!raw) return null;
  let parsed;
  try {
    parsed = policySchema.safeParse(JSON.parse(raw));
  } catch {
    return null;
  }
  return parsed.success && parsed.data.companyId === companyId ? parsed.data : null;
}

export async function activeSeat(db: Db, member: Member) {
  const { companyId, userId, email } = member;
  const rows = await db
    .select()
    .from(collaboratorSeats)
    .where(
      and(
        eq(collaboratorSeats.companyId, companyId),
        eq(collaboratorSeats.userId, userId),
        eq(collaboratorSeats.email, email),
        isNull(collaboratorSeats.revokedAt),
      ),
    )
    .limit(2);
  if (rows.length !== 1) throw forbidden("No active collaborator seat.");
  await excludeBoard(db, member);
  return rows[0]!;
}

export async function excludeBoard(db: Db, { companyId, userId, email }: Member) {
  const [identity] = await db
    .select({ email: authUsers.email })
    .from(authUsers)
    .innerJoin(companies, and(eq(companies.id, companyId), eq(companies.status, "active")))
    .leftJoin(
      instanceUserRoles,
      and(eq(instanceUserRoles.userId, authUsers.id), eq(instanceUserRoles.role, "instance_admin")),
    )
    .where(and(eq(authUsers.id, userId), isNull(instanceUserRoles.id)));
  if (identity?.email.trim().toLowerCase() !== email) throw forbidden("Account or company unavailable.");
  const [ordinary] = await db
    .select({ id: companyMemberships.id })
    .from(companyMemberships)
    .where(
      and(
        eq(companyMemberships.companyId, companyId),
        eq(companyMemberships.principalType, "user"),
        eq(companyMemberships.principalId, userId),
      ),
    );
  if (ordinary) throw forbidden("An existing board account cannot accept a restricted seat.");
}

type Agent = Pick<
  typeof agents.$inferSelect,
  | "id"
  | "companyId"
  | "adapterConfig"
  | "runtimeConfig"
  | "name"
  | "adapterType"
  | "status"
  | "lifecycleState"
  | "lifecycleHolds"
>;

export function buildCatalog(policy: Policy, rows: Agent[], ids?: string[]) {
  const targets: Target[] = [];
  const allowed = rows.filter(
    (row) =>
      row.companyId === policy.companyId &&
      (!ids || ids.includes(row.id)) &&
      row.lifecycleState === "ready" &&
      row.lifecycleHolds.length === 0 &&
      ["active", "idle", "running"].includes(row.status),
  );
  for (const row of allowed) {
    const main = isMainAgent(row);
    const engine = main ? row.adapterConfig.provider : bridgeWorkerProvider(row);
    if (engine !== "codex" && engine !== "claude") continue;
    const provider = engine === "codex" ? "openai" : "anthropic";
    if (!policy[provider].length) continue;
    const instructions = policy.instructions[row.id];
    const model = mappedModel(policy, row.adapterConfig.model, engine);
    if (!model || !instructions) continue;
    if (
      !main &&
      row.runtimeConfig?.requireProjectWorkspace !== true &&
      row.runtimeConfig?.requireTaskWorktree !== true
    )
      continue;
    targets.push({
      id: row.id,
      name: row.name,
      provider,
      role: main ? "main" : "worker",
      instructions,
      model,
      workerIds: [],
    });
  }
  for (const main of targets.filter((t) => t.role === "main")) {
    const source = allowed.find((a) => a.id === main.id)!;
    const delegation = pmWorkerPolicySchema.safeParse(source.runtimeConfig?.pmDelegation);
    if (!delegation.success) continue;
    for (const worker of delegation.data.workers) {
      const target = targets.find((t) => t.role === "worker" && t.id === worker.agentId);
      if (!target || worker.harness !== "ccpocket_bridge") continue;
      const sourceWorker = allowed.find((a) => a.id === target.id)!;
      if (!bridgeWorkerSupportsHost(sourceWorker, agentHost(source))) continue;
      if (
        worker.selections.some(
          (s) =>
            !s.aiConnection &&
            s.model.startsWith(agentHost(source) + "/") &&
            mappedModel(policy, s.model, sourceWorker.adapterConfig.provider) === target.model,
        )
      )
        main.workerIds.push(target.id);
    }
  }
  return targets;
}

function mappedModel(policy: Policy, selector: unknown, engine: unknown) {
  if (typeof selector !== "string" || !Object.hasOwn(policy.models, selector)) return null;
  const parts = selector.split("/");
  if (
    parts.length !== 3 ||
    parts[1] !== engine ||
    !/^(?:family:)?(?:gpt-|claude-|opus-|sonnet-|haiku-)[\w.-]+$/.test(parts[2]!)
  )
    return null;
  const model = policy.models[selector]!;
  return model.startsWith(engine === "codex" ? "gpt-" : "claude-") ? model : null;
}

export async function catalog(db: Db, policy: Policy, ids?: string[]) {
  if (ids && !ids.length) return [];
  const rows = await db
    .select({
      id: agents.id,
      name: agents.name,
      companyId: agents.companyId,
      adapterType: agents.adapterType,
      adapterConfig: agents.adapterConfig,
      runtimeConfig: agents.runtimeConfig,
      status: agents.status,
      lifecycleState: agents.lifecycleState,
      lifecycleHolds: agents.lifecycleHolds,
    })
    .from(agents)
    .where(and(eq(agents.companyId, policy.companyId), ids ? inArray(agents.id, ids) : undefined));
  return buildCatalog(policy, rows, ids);
}

export function publicAgents(targets: Target[]): CollaboratorAgent[] {
  return targets.map(({ id, name, role, provider, workerIds }) => ({ id, name, role, provider, workerIds }));
}

export async function validateAssignment(db: Db, policy: Policy, ids: string[]) {
  const targets = await catalog(db, policy, ids);
  if (
    targets.length !== ids.length ||
    targets.some((t) => t.role === "worker" && !targets.some((m) => m.workerIds.includes(t.id)))
  )
    throw unprocessable("Select only available agents and workers allowed by a selected main.");
}
