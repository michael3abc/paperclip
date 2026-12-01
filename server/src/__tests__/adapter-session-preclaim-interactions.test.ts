import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { agents, companies, createDb, heartbeatRuns, issues, EMBEDDED_POSTGRES_TEST_TIMEOUT_MS } from "@paperclipai/db";
import { startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { createLocalAgentJwt } from "../agent-auth-jwt.js";
import { actorMiddleware } from "../middleware/auth.js";
import { errorHandler } from "../middleware/error-handler.js";
import { issueRoutes } from "../routes/issues.js";
import { issueThreadInteractionService } from "../services/issue-thread-interactions.js";
import { claimAdapterSessionAuthority } from "../services/adapter-session-authority.js";

// All persistence is owned by this suite. No provider/agent may be woken.
vi.mock("../services/heartbeat.js", () => ({ heartbeatService: () => ({
  wakeup: vi.fn(() => { throw new Error("Preclaim relay must not wake an agent"); }),
}) }));

describe("preclaim native question relay", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  beforeAll(async () => {
    vi.stubEnv("PAPERCLIP_AGENT_JWT_SECRET", "preclaim-test-secret");
    vi.stubEnv("PAPERCLIP_INSTANCE_ID", "preclaim-test");
    database = await startEmbeddedPostgresTestDatabase("preclaim-relay-");
    db = createDb(database.connectionString);
  }, EMBEDDED_POSTGRES_TEST_TIMEOUT_MS);
  afterAll(async () => { vi.unstubAllEnvs(); await db?.$client.end({ timeout: 0 }); await database?.cleanup(); });

  async function fixture() {
    const companyId = randomUUID(), agentId = randomUUID(), issueId = randomUUID(), runId = randomUUID();
    const identifier = `P${companyId.slice(0, 8).toUpperCase()}-1`;
    await db.insert(companies).values({ id: companyId, name: "Preclaim relay", issuePrefix: companyId.slice(0, 8) });
    await db.insert(agents).values({ id: agentId, companyId, name: "Main", adapterType: "ccpocket_bridge", status: "running" });
    await db.insert(issues).values({ id: issueId, companyId, identifier, title: "Waiting for native question", status: "in_progress", assigneeAgentId: agentId });
    await db.insert(heartbeatRuns).values({ id: runId, companyId, agentId, issueId, status: "running",
      contextSnapshot: { issueId }, runnerProfileJson: { adapterDispatch: { adapterType: "ccpocket_bridge" } } });
    await db.update(issues).set({ executionRunId: runId }).where(eq(issues.id, issueId));
    const app = express();
    app.use(express.json());
    app.use(actorMiddleware(db, { deploymentMode: "authenticated", resolveSession: async () => null }));
    app.use("/api", issueRoutes(db, {} as Parameters<typeof issueRoutes>[1]));
    app.use(errorHandler);
    const token = createLocalAgentJwt(agentId, companyId, "ccpocket_bridge", runId)!;
    const input = { kind: "ask_user_questions" as const, resolverPolicy: "human_only" as const,
      continuationPolicy: "none" as const, sourceRunId: runId,
      payload: { version: 1 as const, questions: [{ id: "scope", prompt: "Scope?", required: true,
        selectionMode: "single" as const, options: [{ id: "all", label: "All" }] }] } };
    const issue = { id: issueId, companyId, status: "in_progress" };
    const actor = { agentId, runId };
    const post = (path: string, body: object, reference: string = issueId) => request(app).post(`/api/issues/${reference}${path}`)
      .set("Authorization", `Bearer ${token}`).send(body);
    return { companyId, agentId, issueId, identifier, runId, input, issue, actor, post };
  }

  it("creates a human-only question with 201 before acquiring session authority", async () => {
    const f = await fixture();
    const input = { ...f.input, idempotencyKey: "native-question" };
    const response = await f.post("/interactions", input);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body).toMatchObject({ kind: "ask_user_questions", sourceRunId: f.runId, continuationPolicy: "none" });
    const replay = await f.post("/interactions", input);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(response.body.id);
  });

  it("also permits the current checkout run and withdraws its own question", async () => {
    const f = await fixture();
    const card = await issueThreadInteractionService(db).create(f.issue, f.input, {});
    await db.update(issues).set({ executionRunId: null, checkoutRunId: f.runId }).where(eq(issues.id, f.issueId));
    expect((await f.post("/interactions", f.input)).status).toBe(201);
    const response = await f.post(`/interactions/${card.id}/withdraw`, { reason: "Native question closed" });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(response.body.status).toBe("cancelled");
  });

  it("keeps issue identifier routes scoped to the authenticated company", async () => {
    const f = await fixture();
    const response = await f.post("/interactions", f.input, f.identifier);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect((await f.post(`/interactions/${response.body.id}/withdraw`, {}, f.identifier)).status).toBe(200);
    const foreign = await fixture();
    expect((await f.post("/interactions", f.input, foreign.identifier)).status).toBe(403);
  });

  it("keeps comments, other interaction kinds, policies and source runs forbidden", async () => {
    const f = await fixture();
    expect((await f.post("/comments", { body: "No write authority" })).status).toBe(403);
    for (const change of [
      { kind: "request_confirmation", payload: { version: 1, prompt: "Continue?" } },
      { resolverPolicy: "anyone" }, { continuationPolicy: "wake_assignee" },
      { sourceRunId: randomUUID() }, { sourceRunId: null },
    ]) {
      expect((await f.post("/interactions", { ...f.input, ...change })).status).toBe(403);
    }
    expect((await f.post("/interactions", { ...f.input, sourceRunId: undefined })).status).toBe(403);
    expect((await f.post("/interactions", { ...f.input, resolverPolicy: undefined })).status).toBe(403);
    expect((await f.post("/interactions", { ...f.input, continuationPolicy: undefined })).status).toBe(403);
  });

  it.each(["cancelled", "requested", "superseded", "replaced", "revoked", "taken_over", "malformed"])("rejects %s runs", async (state) => {
    const f = await fixture();
    const card = await issueThreadInteractionService(db).create(f.issue, f.input, {});
    if (state === "cancelled") await db.update(heartbeatRuns).set({ status: "cancelled" }).where(eq(heartbeatRuns.id, f.runId));
    if (state === "requested" || state === "superseded") await db.update(heartbeatRuns).set({ resultJson: state === "requested"
      ? { executionCancellation: { state: "requested" } } : { freshContinuationSupersededAt: new Date().toISOString() } }).where(eq(heartbeatRuns.id, f.runId));
    if (state === "replaced") await db.update(issues).set({ executionRunId: null }).where(eq(issues.id, f.issueId));
    if (state === "malformed") await db.update(heartbeatRuns).set({ runnerProfileJson: {
      adapterDispatch: { adapterType: "ccpocket_bridge" }, adapterSessionAuthority: { schema: "unknown" },
    } }).where(eq(heartbeatRuns.id, f.runId));
    if (state === "revoked" || state === "taken_over") {
      const claim = { hostId: "test", provider: "codex", nativeSessionId: randomUUID(), bridgeSessionId: randomUUID(),
        operationId: randomUUID(), expectedPreviousRunId: null, expectedGeneration: 0 };
      const bound = { companyId: f.companyId, agentId: f.agentId, runId: f.runId, taskKey: f.issueId };
      const authority = await claimAdapterSessionAuthority(db, bound, claim);
      if (state === "revoked") await db.update(heartbeatRuns).set({ runnerProfileJson: {
        adapterDispatch: { adapterType: "ccpocket_bridge" }, adapterSessionAuthority: { ...authority, revoked: true },
      } }).where(eq(heartbeatRuns.id, f.runId));
      else {
        const next = randomUUID();
        await db.insert(heartbeatRuns).values({ id: next, companyId: f.companyId, agentId: f.agentId, issueId: f.issueId, status: "running" });
        await claimAdapterSessionAuthority(db, { ...bound, runId: next }, { ...claim, operationId: randomUUID() });
      }
    }
    expect((await f.post("/interactions", f.input)).status).toBe(403);
    await expect(issueThreadInteractionService(db).create(f.issue, f.input, f.actor)).rejects.toMatchObject({ status: 403 });
    if (state !== "replaced") {
      expect((await f.post(`/interactions/${card.id}/withdraw`, {})).status).toBe(403);
      await expect(issueThreadInteractionService(db).withdrawInteraction(f.issue, card.id, {}, f.actor)).rejects.toMatchObject({ status: 403 });
    }
  });

  it("checks the same restrictions inside the service transaction", async () => {
    const f = await fixture(), svc = issueThreadInteractionService(db);
    const card = await svc.create(f.issue, f.input, f.actor);
    await expect(svc.create(f.issue, { ...f.input, continuationPolicy: "wake_assignee" }, f.actor)).rejects.toMatchObject({ status: 403 });
    const other = await svc.create(f.issue, { ...f.input, sourceRunId: null }, {});
    expect((await f.post(`/interactions/${other.id}/withdraw`, {})).status).toBe(403);
    await expect(svc.withdrawInteraction(f.issue, other.id, {}, f.actor)).rejects.toMatchObject({ status: 403 });
    expect((await svc.withdrawInteraction(f.issue, card.id, {}, f.actor)).status).toBe("cancelled");
  });

  it("rechecks cancellation at commit after the pre-transaction create check passed", async () => {
    const f = await fixture();
    const transaction = db.transaction.bind(db);
    const gate = vi.spyOn(db, "transaction").mockImplementationOnce((async (callback, ...args) => {
      await db.update(heartbeatRuns).set({ resultJson: { executionCancellation: { state: "requested" } } })
        .where(eq(heartbeatRuns.id, f.runId));
      return transaction(callback, ...args);
    }) as typeof db.transaction);
    try {
      await expect(issueThreadInteractionService(db).create(f.issue, f.input, f.actor)).rejects.toMatchObject({ status: 403 });
      expect(gate).toHaveBeenCalledOnce();
      expect(await issueThreadInteractionService(db).listForIssue(f.issueId)).toEqual([]);
    } finally { gate.mockRestore(); }
  });
});
