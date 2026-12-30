import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import {
  instanceUserRoles,
  adapterAuthSessions,
  environments,
  aiProviderDefaults,
  agents,
  authUsers,
  collaboratorSeats,
  collaboratorTurns,
  companies,
  companyMemberships,
  createDb,
} from "@paperclipai/db";
import { startEmbeddedPostgresTestDatabase } from "@paperclipai/db/test-embedded-postgres";
import { collaborationRoutes } from "../routes/collaboration.js";
import { admit, executeTurn } from "../services/collaboration/turns.js";
import { activeSeat, type Member, type Policy, type Target } from "../services/collaboration/policy.js";
import { containerArgs } from "../services/collaboration/runtime.js";
import { aiConnectionService } from "../services/ai-connections.js";
import { loginIntent, memberCredential, verifySubscription } from "../services/collaboration/subscription.js";

const companyId = randomUUID(),
  mainId = randomUUID(),
  workerId = randomUUID(),
  otherId = randomUUID(),
  nextId = randomUUID();
const selector = "fixture/codex/family:gpt-fixture";
const choice = randomUUID();
const policy: Policy = {
  companyId,
  image: "sha256:" + "0".repeat(64),
  models: { [selector]: "gpt-fixture" },
  instructions: { [mainId]: "main", [workerId]: "worker", [otherId]: "restricted", [nextId]: "follow up" },
  openai: ["org-1"],
  anthropic: ["org-2"],
};
const person = (userId: string) => ({ userId, companyId, email: userId + "@example.test" });
const alice = person("alice"),
  bob = person("bob"),
  carol = person("carol"),
  dora = person("dora"),
  owner = person("owner");
const app = express();
let db: ReturnType<typeof createDb>,
  database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>,
  home: string;
const api = "/api/collaboration/" + companyId;
const invite = (member: Member, agentIds: string[]) =>
  request(app)
    .post(api + "/manage")
    .set("as", "owner")
    .send({ email: member.email, agentIds });
const accept = (member: Member, token: string) =>
  request(app)
    .post(api + "/accept")
    .set("as", member.userId)
    .send({ token });
const turn = () => ({
  requestId: randomUUID(),
  mainId,
  prompt: "hello",
  workerIds: [workerId],
  review: true,
});
beforeAll(async () => {
  home = await mkdtemp(path.join(tmpdir(), "seat-test-"));
  vi.stubEnv("PAPERCLIP_HOME", home);
  vi.stubEnv("PAPERCLIP_INSTANCE_ID", "seat-fixtures");
  vi.stubEnv("PAPERCLIP_COLLABORATOR_POLICY", JSON.stringify(policy));
  database = await startEmbeddedPostgresTestDatabase("collaborator-fixture-");
  db = createDb(database.connectionString);
  await db.insert(companies).values({ id: companyId, name: "Fixture", issuePrefix: "FCT" });
  await db.insert(authUsers).values(
    [alice, bob, carol, dora, owner].map((m) => ({
      id: m.userId,
      email: m.email,
      name: m.userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
  );
  await db
    .insert(companyMemberships)
    .values({ companyId, principalType: "user", principalId: owner.userId, membershipRole: "owner" });
  const config = { provider: "codex", hostId: "fixture", model: selector };
  await db.insert(agents).values([
    {
      id: mainId,
      companyId,
      name: "Main",
      adapterType: "ccpocket_bridge",
      adapterConfig: { ...config, role: "main" },
      runtimeConfig: {
        pmDelegation: {
          version: 2,
          defaultSelectionId: choice,
          workers: [workerId, nextId].map((agentId) => ({
            agentId,
            harness: "ccpocket_bridge",
            selections: [
              {
                id: agentId === workerId ? choice : randomUUID(),
                model: selector,
                thinking: null,
                permission: "default",
                speed: "standard",
              },
            ],
          })),
        },
      },
    },
    {
      id: otherId,
      companyId,
      name: "Other",
      adapterType: "ccpocket_bridge",
      adapterConfig: { ...config, role: "main" },
    },
    {
      id: nextId,
      companyId,
      name: "Followup",
      adapterType: "ccpocket_bridge",
      adapterConfig: config,
      runtimeConfig: { requireProjectWorkspace: true },
    },
    {
      id: workerId,
      companyId,
      name: "Worker",
      adapterType: "ccpocket_bridge",
      adapterConfig: config,
      runtimeConfig: { requireProjectWorkspace: true },
    },
  ]);
  app.use(express.json(), (req, _res, next) => {
    const member = person(req.get("as") ?? "anon");
    req.actor = {
      type: "board",
      source: "session",
      sessionId: "session",
      userId: member.userId,
      userEmail: member.email,
      companyIds: member.userId === "owner" ? [companyId] : [],
    };
    next();
  });
  app.use("/api", collaborationRoutes(db, { deploymentMode: "authenticated" }));
  app.use(((e, _req, res, _next) =>
    res
      .status(e.status ?? (e.name === "ZodError" ? 400 : 500))
      .json({ error: e.message })) as express.ErrorRequestHandler);
  for (const member of [alice, bob, dora]) {
    const { body } = await invite(
      member,
      member === alice ? [mainId, workerId, nextId] : [mainId, workerId],
    ).expect(201);
    await accept(member, body.path.split("#invite=")[1]).expect(204);
  }
}, 90000);
afterAll(async () => {
  await database?.cleanup();
  vi.unstubAllEnvs();
  if (home) await rm(home, { recursive: true, force: true });
});

describe("restricted company collaboration", () => {
  it("checks owner authority, selector and policy before issuing restricted seats", async () => {
    await request(app)
      .get(api + "/manage")
      .set("as", "alice")
      .expect(403);
    await request(app)
      .get("/api/collaboration/" + randomUUID() + "/me")
      .set("as", "alice")
      .expect(404);
    await invite(alice, [workerId]).expect(422);
    await invite(alice, [randomUUID()]).expect(422);
    await invite(owner, [mainId]).expect(403);
    for (const m of [carol]) {
      const response = await invite(m, [mainId, workerId]);
      expect(response.body).toHaveProperty("path");
      const token = response.body.path.split("#invite=")[1];
      await accept(bob, token).expect(403);
      await accept(m, token).expect(204);
      await accept(m, token).expect(403);
    }
    expect(
      await db.select().from(companyMemberships).where(eq(companyMemberships.companyId, companyId)),
    ).toHaveLength(1);
    const view = await request(app)
      .get(api + "/me")
      .set("as", "carol")
      .expect(200);
    expect(view.body.agents.map((a: Target) => a.id).sort()).toEqual([mainId, workerId].sort());
    expect(JSON.stringify(view.body)).not.toContain("instructions");
    await request(app)
      .post(api + "/turns")
      .set("as", "alice")
      .send({ ...turn(), mainId: otherId })
      .expect(403);
    await request(app)
      .post(api + "/turns")
      .set("as", "alice")
      .send({ ...turn(), userId: "owner" })
      .expect(400);
  });
  it("retains initiating user across dispatch, review, duplicate requests, history and retry", async () => {
    const events: string[] = [];
    const runtime = {
      credential: async (_db: unknown, m: Member) => m.userId,
      invoke: async (_policy: Policy, t: Target, credential: string, prompt: string) => {
        expect(credential).not.toBe("owner");
        if (credential === "bob") expect(prompt).not.toContain("alice-only");
        events.push(credential + "-" + t.role);
        return credential + "-only";
      },
    };
    for (const member of [alice, bob]) {
      const input = turn();
      const entry = await admit(db, member, policy, input);
      expect(entry.start).toBe(true);
      expect((await admit(db, member, policy, input)).start).toBe(false);
      await executeTurn(db, member, policy, entry.turn, runtime);
    }
    expect(events).toEqual([
      "alice-main",
      "alice-worker",
      "alice-main",
      "bob-main",
      "bob-worker",
      "bob-main",
    ]);
    const view = (
      await request(app)
        .get(api + "/me")
        .set("as", "bob")
        .expect(200)
    ).body;
    expect(view.turns).toHaveLength(1);
    expect(view.turns[0].result).toEqual("bob-only");
    const failed = await admit(db, alice, policy, turn());
    const never = vi.fn();
    await executeTurn(db, alice, policy, failed.turn, {
      credential: async () => {
        throw new Error("expired");
      },
      invoke: never,
    });
    expect(never).not.toHaveBeenCalled();
    await expect(admit(db, bob, policy, { ...turn(), retryOf: failed.turn.id })).rejects.toThrow();
    const retry = await admit(db, alice, policy, {
      ...turn(),
      retryOf: failed.turn.id,
      prompt: "substitution",
    });
    expect(retry.turn.prompt).toEqual("hello");
    await executeTurn(db, alice, policy, retry.turn, runtime);
    expect(events.slice(-3)).toEqual(["alice-main", "alice-worker", "alice-main"]);
  });
  it("resumes only the unfinished worker and review with the initiating account", async () => {
    const input = { ...turn(), workerIds: [workerId, nextId] };
    await expect(admit(db, bob, policy, input)).rejects.toThrow();
    const event: string[] = [];
    let stop = true;
    const runtime = {
      credential: async (_db: unknown, m: Member) => m.userId,
      invoke: async (_policy: Policy, t: Target, credential: string) => {
        event.push(credential + "-" + t.name);
        if (stop && t.id === nextId) throw new Error("quota");
        return "saved";
      },
    };
    const first = await admit(db, alice, policy, input);
    await executeTurn(db, alice, policy, first.turn, runtime);
    stop = false;
    const retry = await admit(db, alice, policy, { ...turn(), retryOf: first.turn.id });
    await executeTurn(db, alice, policy, retry.turn, runtime);
    expect(event).toEqual(["alice-Main", "alice-Worker", "alice-Followup", "alice-Followup", "alice-Main"]);
    await expect(admit(db, alice, policy, { ...turn(), retryOf: first.turn.id })).rejects.toThrow(
      "already has a retry",
    );
  });
  it("stores distinct encrypted credentials with no company default and checks the installed agent on each use", async () => {
    const [environment] = await db
      .insert(environments)
      .values({ name: "Member device", driver: "sandbox" })
      .returning();
    async function saveFor(member: Member) {
      const seat = await activeSeat(db, member);
      const { intent } = await loginIntent(db, member, policy, "openai");
      expect(intent.allAgents).toBe(false);
      expect(intent.agentIds.sort()).toEqual([mainId, workerId].sort());
      const sessionId = randomUUID();
      await db.insert(adapterAuthSessions).values({
        id: sessionId,
        publicSessionId: randomUUID(),
        companyId,
        environmentId: environment!.id,
        adapterType: "codex_local",
        startedByUserId: member.userId,
        status: "promoting",
        aiConnection: intent,
        expiresAt: new Date(Date.now() + 60000),
      });
      const credential = JSON.stringify({
        tokens: {
          account_id: "org-1",
          id_token: "fixture",
          access_token: member.userId + "-access",
          refresh_token: member.userId + "-refresh",
        },
      });
      const saved = await aiConnectionService(db, seat.id).save(
        companyId,
        member.userId,
        intent,
        credential,
        {
          id: sessionId,
        },
      );
      return { seat, saved };
    }
    const { seat, saved } = await saveFor(bob);
    const second = await saveFor(dora);
    expect(saved.connectionId).not.toBe(second.saved.connectionId);
    expect(
      await db.select().from(aiProviderDefaults).where(eq(aiProviderDefaults.companyId, companyId)),
    ).toHaveLength(0);
    const target: Target = {
      id: mainId,
      provider: "openai",
      model: "gpt-fixture",
      instructions: "test",
      name: "Test",
      role: "main",
      workerIds: [workerId],
    };
    const observed = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
      if (
        String(url) !== "https://chatgpt.com/backend-api/wham/usage" ||
        !["Bearer bob-access", "Bearer dora-access"].includes(
          new Headers(options?.headers).get("authorization") ?? "",
        )
      )
        throw new Error("Unexpected provider or identity");
      return Response.json({
        account_id: "org-1",
        email:
          new Headers(options?.headers).get("authorization") === "Bearer bob-access" ? bob.email : dora.email,
        plan_type: "business",
        rate_limit: { allowed: true, limit_reached: false },
      });
    });
    try {
      await expect(memberCredential(db, bob, policy, seat.id, target)).resolves.toContain("bob-access");
      await expect(memberCredential(db, alice, policy, seat.id, target)).rejects.toThrow();
      await expect(memberCredential(db, bob, policy, seat.id, { ...target, id: otherId })).rejects.toThrow();
      await expect(
        aiConnectionService(db).select({
          companyId,
          userId: owner.userId,
          agentId: mainId,
          adapterType: "codex_local",
          binding: { ...saved, provider: "openai", mode: "delegated", method: "subscription" },
        }),
      ).rejects.toThrow();
      await expect(memberCredential(db, dora, policy, second.seat.id, target)).resolves.toContain(
        "dora-access",
      );
      await expect(memberCredential(db, dora, policy, seat.id, target)).rejects.toThrow();
      expect(observed).toHaveBeenCalledTimes(2);
      observed.mockImplementationOnce(async () =>
        Response.json({
          account_id: "org-1",
          email: dora.email,
          plan_type: "business",
          rate_limit: { allowed: false, limit_reached: true },
        }),
      );
      const blocked = await admit(db, dora, policy, turn());
      const invoke = vi.fn();
      await executeTurn(db, dora, policy, blocked.turn, { credential: memberCredential, invoke });
      expect(invoke).not.toHaveBeenCalled();
      expect(observed).toHaveBeenCalledTimes(3);
      expect(
        (
          await request(app)
            .get(api + "/me")
            .set("as", "dora")
        ).body.turns[0].result,
      ).toContain("Subscription limit reached");
    } finally {
      observed.mockRestore();
    }
  });
  it("rechecks lifecycle holds, administrator changes and company status before admission", async () => {
    await db
      .update(agents)
      .set({ lifecycleHolds: ["test"] })
      .where(eq(agents.id, workerId));
    try {
      await expect(admit(db, bob, policy, turn())).rejects.toThrow("Agent unavailable");
    } finally {
      await db.update(agents).set({ lifecycleHolds: [] }).where(eq(agents.id, workerId));
    }
    await db.insert(instanceUserRoles).values({ userId: bob.userId });
    try {
      await expect(activeSeat(db, bob)).rejects.toThrow();
    } finally {
      await db.delete(instanceUserRoles).where(eq(instanceUserRoles.userId, bob.userId));
    }
    await db.update(companies).set({ status: "paused" }).where(eq(companies.id, companyId));
    try {
      await expect(activeSeat(db, bob)).rejects.toThrow();
    } finally {
      await db.update(companies).set({ status: "active" }).where(eq(companies.id, companyId));
    }
  });
  it("rejects missing subscription before starting a container and rejects revoked rights at handoff", async () => {
    const { turn: missing } = await admit(db, alice, policy, turn());
    await executeTurn(db, alice, policy, missing);
    expect(
      (await db.select().from(collaboratorTurns).where(eq(collaboratorTurns.id, missing.id)))[0]?.status,
    ).toBe("failed");
    const seat = await activeSeat(db, alice);
    const job = await admit(db, alice, policy, turn());
    const invoke = vi.fn(async () => {
      await request(app)
        .patch(api + "/manage/" + seat.id)
        .set("as", "owner")
        .send({ revision: seat.revision, revoke: true })
        .expect(204);
      return "done";
    });
    await executeTurn(db, alice, policy, job.turn, { credential: async () => "test", invoke });
    expect(invoke).toHaveBeenCalledTimes(1);
    await request(app)
      .get(api + "/me")
      .set("as", "alice")
      .expect(403);
    await expect(admit(db, alice, policy, turn())).rejects.toThrow();
    expect(
      await db
        .select()
        .from(collaboratorSeats)
        .where(and(eq(collaboratorSeats.companyId, companyId), eq(collaboratorSeats.userId, "bob"))),
    ).toHaveLength(1);
  });
  it("validates provider identity and quota and never tries another endpoint", async () => {
    const auth = JSON.stringify({
      tokens: { account_id: "org-1", id_token: "id", access_token: "access", refresh_token: "refresh" },
      OPENAI_API_KEY: "forbidden",
    });
    const profile = {
      account_id: "org-1",
      email: alice.email,
      plan_type: "business",
      rate_limit: { allowed: true, limit_reached: false },
    };
    const response = (body: unknown) => vi.fn(async () => Response.json(body));
    expect(await verifySubscription(policy, alice.email, "openai", auth, response(profile))).not.toContain(
      "forbidden",
    );
    for (const data of [
      { ...profile, email: owner.email },
      { ...profile, account_id: "other" },
      { ...profile, plan_type: "free" },
      { ...profile, rate_limit: { allowed: false, limit_reached: true } },
      {},
    ]) {
      const fetcher = response(data);
      await expect(verifySubscription(policy, alice.email, "openai", auth, fetcher)).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
    const claude = response({
      account: { email: bob.email },
      organization: { uuid: "org-2" },
      five_hour: { utilization: 12 },
    });
    expect(await verifySubscription(policy, bob.email, "anthropic", "fixture", claude)).toBe("fixture");
    await expect(verifySubscription(policy, alice.email, "anthropic", "fixture", claude)).rejects.toThrow();
    const args = containerArgs(policy, "fixture", "openai");
    expect(args[args.indexOf("--network") + 1]).toBe("none");
    expect(args).toContain("chatgpt.com:127.0.0.1");
    expect(args).not.toContain("api.anthropic.com:127.0.0.1");
    expect(args).toContain("--read-only");
    expect(args).not.toContain("--volume");
    expect(args).not.toContain("--env");
    expect(args).not.toContain("host");
  });
});
