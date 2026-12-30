import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { type Db, connectionGrants, toolConnections } from "@paperclipai/db";
import { type CollaboratorProvider, aiConnectionLoginIntentSchema } from "@paperclipai/shared";
import { forbidden, unprocessable } from "../../errors.js";
import { readUsage } from "../ai-connection-usage.js";
import { aiConnectionService } from "../ai-connections.js";
import { activeSeat, catalog, type Policy, type Member, type Target } from "./policy.js";

const field = z
  .string()
  .min(1)
  .max(32768)
  .regex(/^[!-~]+$/);
const codexAuth = z.object({
  tokens: z.object({
    account_id: field,
    access_token: field,
    id_token: field,
    refresh_token: field,
  }),
});
const denied = () =>
  forbidden(
    "Sign in with your own approved company subscription. The account or workspace could not be verified.",
  );
const exhausted = () => unprocessable("Subscription limit reached. Wait for the allowance to reset.");

// A display name, a local default, and an email from an unverified token are
// insufficient. Require live evidence from the selected provider on every use.
export async function verifySubscription(
  policy: Policy,
  email: string,
  provider: CollaboratorProvider,
  credential: string,
  request: typeof fetch = fetch,
) {
  if (!policy[provider].length) throw denied();
  try {
    if (provider === "openai") {
      const { tokens } = codexAuth.parse(JSON.parse(credential));
      if (!policy.openai.includes(tokens.account_id)) throw denied();
      const usage = await readUsage(
        "https://chatgpt.com/backend-api/wham/usage",
        { Authorization: "Bearer " + tokens.access_token, "ChatGPT-Account-Id": tokens.account_id },
        request,
      );
      if (
        usage.account_id !== tokens.account_id ||
        typeof usage.email !== "string" ||
        usage.email.toLowerCase() !== email ||
        !["team", "business", "enterprise", "edu"].includes(String(usage.plan_type))
      )
        throw denied();
      const limit = z.object({ allowed: z.boolean(), limit_reached: z.boolean() }).parse(usage.rate_limit);
      if (
        !limit.allowed ||
        limit.limit_reached ||
        (usage.spend_control as { reached?: unknown } | null)?.reached === true
      )
        throw exhausted();
      // Do not forward arbitrary auth-file configuration, API keys or routing overrides.
      return JSON.stringify({ auth_mode: "chatgpt", tokens });
    }
    const headers = {
      Authorization: "Bearer " + field.parse(credential),
      "anthropic-beta": "oauth-2025-04-20",
    };
    const profile = await readUsage("https://api.anthropic.com/api/oauth/profile", headers, request);
    const account = z.object({ email: z.string().email() }).parse(profile.account);
    const org = z.object({ uuid: field }).parse(profile.organization);
    if (account.email.toLowerCase() !== email || !policy.anthropic.includes(org.uuid)) throw denied();
    const usage = await readUsage("https://api.anthropic.com/api/oauth/usage", headers, request);
    const window = z.object({ utilization: z.number().nonnegative() });
    const limits = Object.entries(usage).filter(
      ([key, v]) => v != null && /^(five_hour|seven_day)/.test(key),
    );
    if (!limits.length) throw denied();
    if (limits.some(([, v]) => window.parse(v).utilization >= 100)) throw exhausted();
    return credential;
  } catch (error) {
    if (error instanceof Error && error.message === exhausted().message) throw exhausted();
    throw denied();
  }
}

export async function ownConnections(db: Db, member: Member, seatId: string) {
  const { companyId, userId } = member;
  return db
    .select({
      connectionId: toolConnections.id,
      grantId: connectionGrants.id,
      provider: sql<string>`${toolConnections.config}->'ai'->>'provider'`,
    })
    .from(toolConnections)
    .innerJoin(
      connectionGrants,
      and(eq(connectionGrants.companyId, companyId), eq(connectionGrants.connectionId, toolConnections.id)),
    )
    .where(
      and(
        eq(toolConnections.companyId, companyId),
        eq(toolConnections.connectionPurpose, "ai"),
        eq(toolConnections.createdByUserId, userId),
        eq(connectionGrants.kind, "user"),
        eq(connectionGrants.subjectUserId, userId),
        eq(connectionGrants.createdByUserId, userId),
        sql`${toolConnections.config}->>'collaboratorSeatId' = ${seatId}`,
        sql`${toolConnections.config}->'ai'->>'method' = 'subscription'`,
      ),
    );
}

export async function loginIntent(db: Db, member: Member, policy: Policy, provider: CollaboratorProvider) {
  const seat = await activeSeat(db, member);
  const ids = (await catalog(db, policy, seat.agentIds))
    .filter((t) => t.provider === provider)
    .map((t) => t.id)
    .sort();
  if (!ids.length) throw forbidden("No assigned agent uses that provider.");
  const rows = (await ownConnections(db, member, seat.id)).filter((r) => r.provider === provider);
  if (rows.length > 1) throw denied();
  return {
    seat,
    intent: aiConnectionLoginIntentSchema.parse({
      provider,
      method: "subscription",
      ownership: "personal",
      name: "Collaborator " + provider,
      agentIds: ids,
      allAgents: false,
      connectionId: rows[0]?.connectionId,
    }),
  };
}

export async function memberCredential(
  db: Db,
  member: Member,
  policy: Policy,
  seatId: string,
  agent: Target,
) {
  const { companyId, userId } = member;
  const rows = (await ownConnections(db, member, seatId)).filter((r) => r.provider === agent.provider);
  if (rows.length !== 1) throw denied();
  const service = aiConnectionService(db, seatId);
  const { connectionId, grantId } = rows[0]!;
  const selected = await service.select({
    companyId,
    userId,
    agentId: agent.id,
    adapterType: agent.provider === "openai" ? "codex_local" : "claude_local",
    binding: { mode: "delegated", provider: agent.provider, method: "subscription", connectionId, grantId },
  });
  const credential = await service.credential(selected, 0, {
    responsibleUserId: userId,
    actorType: "user",
    actorId: userId,
  });
  return verifySubscription(policy, member.email, agent.provider, credential);
}
