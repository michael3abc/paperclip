import { createHash, randomBytes } from "node:crypto";
import { Router, type Request } from "express";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { type Db, companies, companyMemberships, collaboratorSeats as seats } from "@paperclipai/db";
import {
  collaboratorEdit,
  collaboratorInvite,
  collaboratorProvider,
  collaboratorRequest,
  localAiLoginCodeSchema,
} from "@paperclipai/shared";
import { assertBoard, assertCompanyAccess } from "./authz.js";
import { conflict, forbidden, notFound, unprocessable } from "../errors.js";
import { logger } from "../middleware/logger.js";
import { logActivity } from "../services/activity-log.js";
import {
  activeSeat,
  catalog,
  configuredPolicy,
  excludeBoard,
  publicAgents,
  validateAssignment,
  type Member,
} from "../services/collaboration/policy.js";
import { loginIntent, ownConnections, verifySubscription } from "../services/collaboration/subscription.js";
import { admit, executeTurn, history } from "../services/collaboration/turns.js";
import { supportsLocalAiLogin, type LocalAiLoginPolicyOptions } from "../services/local-ai-login-policy.js";
import { localAiLoginService } from "../services/local-ai-login.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const id = z.string().uuid();
const base = "/collaboration/:companyId";
const login = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }).strict(),
  ...(["check", "complete", "cancel"] as const).map((action) =>
    z.object({ action: z.literal(action), sessionId: id }).strict(),
  ),
  z.object({ action: z.literal("code"), sessionId: id, browserCode: localAiLoginCodeSchema }).strict(),
]);

function session(req: Request): Member {
  assertBoard(req);
  const actor = req.actor;
  if (!actor.userId || actor.source !== "session" || !actor.userEmail || !actor.sessionId)
    throw forbidden("Sign in with your Paperclip account.");
  return {
    companyId: id.parse(req.params.companyId),
    userId: actor.userId,
    email: actor.userEmail.trim().toLowerCase(),
  };
}

async function owner(db: Db, req: Request) {
  const user = session(req);
  assertCompanyAccess(req, user.companyId);
  const [row] = await db
    .select({ id: companyMemberships.id })
    .from(companyMemberships)
    .where(
      and(
        eq(companyMemberships.companyId, user.companyId),
        eq(companyMemberships.principalId, user.userId),
        eq(companyMemberships.principalType, "user"),
        eq(companyMemberships.status, "active"),
        eq(companyMemberships.membershipRole, "owner"),
      ),
    );
  if (!row) throw forbidden("Only the company owner can manage collaborator seats.");
  return user;
}

function inviteLog(db: Db, actor: Member, seatId: string, action: string) {
  return logActivity(db, {
    companyId: actor.companyId,
    actorType: "user",
    actorId: actor.userId,
    action: "collaborator." + action,
    entityType: "collaborator_seat",
    entityId: seatId,
  });
}

export function collaborationRoutes(db: Db, options: LocalAiLoginPolicyOptions): Router {
  const router = Router();
  router.use(base, (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (options.deploymentMode !== "authenticated" || !configuredPolicy(String(req.params.companyId))) {
      if (req.method === "GET" && req.path === "/manage") return res.json(null);
      throw notFound();
    }
    next();
  });

  router.get(base + "/manage", async (req, res) => {
    const { companyId } = await owner(db, req);
    const policy = configuredPolicy(companyId)!;
    const items = await db
      .select({
        id: seats.id,
        email: seats.email,
        agentIds: seats.agentIds,
        revision: seats.revision,
        userId: seats.userId,
        expiresAt: seats.expiresAt,
      })
      .from(seats)
      .where(and(eq(seats.companyId, companyId), isNull(seats.revokedAt)))
      .orderBy(desc(seats.createdAt));
    res.json({
      agents: publicAgents(await catalog(db, policy)),
      seats: items.map(({ userId, expiresAt, ...rest }) => ({
        ...rest,
        status: userId ? "active" : expiresAt.getTime() <= Date.now() ? "expired" : "invited",
      })),
    });
  });
  router.post(base + "/manage", async (req, res) => {
    const actor = await owner(db, req);
    const { companyId } = actor;
    const { email, agentIds } = collaboratorInvite.parse(req.body);
    if (email === actor.email) throw forbidden("Use a separate account.");
    await validateAssignment(db, configuredPolicy(companyId)!, agentIds);
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + 72 * 3600000);
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${companyId + ":collaborator:" + hash(email)},0))`,
      );
      const [duplicate] = await tx
        .select({ id: seats.id })
        .from(seats)
        .where(
          and(
            eq(seats.companyId, companyId),
            eq(seats.email, email),
            isNull(seats.revokedAt),
            or(sql`${seats.userId} is not null`, gt(seats.expiresAt, new Date())),
          ),
        );
      if (duplicate) throw conflict("Already invited or active. Edit or revoke the existing seat.");
      const [seat] = await tx
        .insert(seats)
        .values({ companyId, email, tokenHash: hash(token), expiresAt, agentIds })
        .returning({ id: seats.id });
      await inviteLog(tx as unknown as Db, actor, seat!.id, "invited");
    });
    res.status(201).json({ path: "/collaborate/" + companyId + "#invite=" + token });
  });
  router.patch(base + "/manage/:seatId", async (req, res) => {
    const actor = await owner(db, req);
    const seatId = id.parse(req.params.seatId);
    const { revision, agentIds, revoke } = collaboratorEdit.parse(req.body);
    if (agentIds) await validateAssignment(db, configuredPolicy(actor.companyId)!, agentIds);
    await db.transaction(async (tx) => {
      const [item] = await tx
        .update(seats)
        .set({
          revision: revision + 1,
          ...(revoke ? { revokedAt: new Date(), tokenHash: null, agentIds: [] } : { agentIds }),
        })
        .where(
          and(
            eq(seats.companyId, actor.companyId),
            eq(seats.id, seatId),
            eq(seats.revision, revision),
            isNull(seats.revokedAt),
          ),
        )
        .returning({ id: seats.id });
      if (!item) throw conflict("The seat changed or is unavailable. Reload the list.");
      await inviteLog(tx as unknown as Db, actor, seatId, revoke ? "revoked" : "assigned");
    });
    res.sendStatus(204);
  });

  async function memberContext(req: Request) {
    const member = session(req);
    if (req.actor.isInstanceAdmin) throw forbidden("Use a separate non-administrator account.");
    const [company] = await db
      .select({ name: companies.name })
      .from(companies)
      .where(and(eq(companies.id, member.companyId), eq(companies.status, "active")));
    if (!company) throw forbidden("Company unavailable.");
    return { member, company: company.name, policy: configuredPolicy(member.companyId)! };
  }
  router.post(base + "/accept", async (req, res) => {
    const { member } = await memberContext(req);
    const { token } = z
      .object({ token: z.string().regex(/^[\w-]{43}$/) })
      .strict()
      .parse(req.body);
    await db.transaction(async (tx) => {
      const scope = tx as unknown as Db;
      await excludeBoard(scope, member);
      const [item] = await tx
        .update(seats)
        .set({ userId: member.userId, tokenHash: null })
        .where(
          and(
            eq(seats.companyId, member.companyId),
            eq(seats.email, member.email),
            eq(seats.tokenHash, hash(token)),
            isNull(seats.userId),
            isNull(seats.revokedAt),
            gt(seats.expiresAt, new Date()),
          ),
        )
        .returning({ id: seats.id });
      if (!item) throw forbidden("Wrong account, expired or already used invite.");
      await inviteLog(scope, member, item.id, "accepted");
    });
    res.sendStatus(204);
  });
  router.get(base + "/me", async (req, res) => {
    const { member, company, policy } = await memberContext(req);
    const seat = await activeSeat(db, member);
    const targets = await catalog(db, policy, seat.agentIds);
    const accounts = (await ownConnections(db, member, seat.id)).map((c) => c.provider);
    const mainId = id.optional().parse(req.query.mainId);
    res.json({
      company,
      email: member.email,
      agents: publicAgents(targets),
      accounts,
      turns: await history(db, member, seat.id, targets, mainId),
    });
  });
  router.post(base + "/login/:provider", async (req, res) => {
    const { member, policy } = await memberContext(req);
    if (!supportsLocalAiLogin(options)) throw unprocessable("Isolated sign-in is disabled on this host.");
    const provider = collaboratorProvider.parse(req.params.provider);
    const input = login.parse(req.body);
    const { companyId, userId } = member;
    const { seat, intent } = await loginIntent(db, member, policy, provider);
    const service = localAiLoginService(db, {
      seatId: seat.id,
      revision: seat.revision,
      verify: async (_intent, value) => {
        await verifySubscription(policy, member.email, provider, value);
        const fresh = await activeSeat(db, member);
        if (fresh.id !== seat.id || fresh.revision !== seat.revision) throw forbidden("Access changed.");
      },
    });
    if (input.action === "start") return res.json(await service.start(companyId, userId, intent));
    if (input.action === "check")
      return res.json(await service.check(companyId, userId, intent, input.sessionId));
    if (input.action === "complete") await service.complete(companyId, userId, input.sessionId, intent);
    else if (input.action === "code") {
      if (provider !== "anthropic") throw forbidden();
      await service.submitCode(companyId, userId, input.sessionId, input.browserCode, {
        allowHostedGoogle: false,
      });
    } else await service.cancel(companyId, userId, input.sessionId);
    res.sendStatus(204);
  });
  router.post(base + "/turns", async (req, res) => {
    const { member, policy } = await memberContext(req);
    const { turn, start } = await admit(db, member, policy, collaboratorRequest.parse(req.body));
    if (start)
      void executeTurn(db, member, policy, turn).catch(() =>
        logger.error({ companyId: member.companyId, turnId: turn.id }, "Could not settle collaborator turn"),
      );
    res.status(202).json({ id: turn.id });
  });
  return router;
}
