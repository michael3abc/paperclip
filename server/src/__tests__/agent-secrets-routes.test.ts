import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  activityLog,
  agents,
  companies,
  companySecretBindings,
  companySecretProviderConfigs,
  companySecretVersions,
  companySecrets,
  createDb,
  heartbeatRuns,
  issues,
  projects,
  secretAccessEvents,
} from "@paperclipai/db";
import { LOW_TRUST_REVIEW_PRESET, type AgentApiKeyScope } from "@paperclipai/shared";
import { REDACTED_EVENT_VALUE } from "../redaction.js";
import { errorHandler } from "../middleware/error-handler.js";
import { secretRoutes } from "../routes/secrets.js";
import { secretService } from "../services/secrets.js";
import { createRunSecretRedactionRegistry } from "../services/run-secret-redaction.js";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

describeEmbeddedPostgres("agent secret routes", () => {
  let stopDb: (() => Promise<void>) | null = null;
  let db!: ReturnType<typeof createDb>;
  const previousKeyFile = process.env.PAPERCLIP_SECRETS_MASTER_KEY_FILE;
  const secretsTmpDir = path.join(os.tmpdir(), `paperclip-agent-secret-routes-${randomUUID()}`);

  beforeAll(async () => {
    mkdirSync(secretsTmpDir, { recursive: true });
    process.env.PAPERCLIP_SECRETS_MASTER_KEY_FILE = path.join(secretsTmpDir, "master.key");
    const started = await startEmbeddedPostgresTestDatabase("agent-secret-routes");
    stopDb = started.cleanup;
    db = createDb(started.connectionString);
  });

  afterEach(async () => {
    await db.delete(activityLog);
    await db.delete(secretAccessEvents);
    await db.delete(companySecretBindings);
    await db.delete(companySecretVersions);
    await db.delete(companySecrets);
    await db.delete(companySecretProviderConfigs);
    await db.delete(issues);
    await db.delete(projects);
    await db.delete(heartbeatRuns);
    await db.delete(agents);
    await db.delete(companies);
  });

  afterAll(async () => {
    await stopDb?.();
    if (previousKeyFile === undefined) delete process.env.PAPERCLIP_SECRETS_MASTER_KEY_FILE;
    else process.env.PAPERCLIP_SECRETS_MASTER_KEY_FILE = previousKeyFile;
    rmSync(secretsTmpDir, { recursive: true, force: true });
  });

  async function seedAgentRun(permissions: Record<string, unknown> = {}) {
    const companyId = randomUUID();
    const agentId = randomUUID();
    const heartbeatRunId = randomUUID();
    await db.insert(companies).values({
      id: companyId,
      name: "Agent secret routes",
      issuePrefix: `S${companyId.slice(0, 7)}`.toUpperCase(),
      status: "active",
    });
    await db.insert(agents).values({
      id: agentId,
      companyId,
      name: "Secret reader",
      role: "engineer",
      adapterType: "codex_local",
      adapterConfig: {},
      permissions,
      status: "idle",
    });
    await db.insert(heartbeatRuns).values({
      id: heartbeatRunId,
      companyId,
      agentId,
      status: "running",
      contextSnapshot: {},
    });
    return { companyId, agentId, heartbeatRunId };
  }

  function createApp(
    fixture: Awaited<ReturnType<typeof seedAgentRun>>,
    keyScope: AgentApiKeyScope = { kind: "standard" },
    source: "agent_jwt" | "agent_key" = "agent_jwt",
  ) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.actor = {
        type: "agent",
        agentId: fixture.agentId,
        companyId: fixture.companyId,
        runId: fixture.heartbeatRunId,
        keyScope,
        keyId: source === "agent_key" ? randomUUID() : undefined,
        source,
      };
      next();
    });
    app.use("/api", secretRoutes(db));
    app.use(errorHandler);
    return app;
  }

  it("rejects an unclassified legacy node-state secret even through an existing agent binding", async () => {
    const fixture = await seedAgentRun();
    const svc = secretService(db);
    const value = "paperclip-tailscale-state-v1:fixture-legacy-node-state";
    const legacy = await svc.create(fixture.companyId, { name: "Legacy network", key: "LEGACY_NETWORK", provider: "local_encrypted", value });
    await svc.createBinding({ companyId: fixture.companyId, secretId: legacy.id,
      targetType: "agent", targetId: fixture.agentId, configPath: "env.ANTHROPIC_AUTH_TOKEN" });
    const response = await request(createApp(fixture)).post("/api/agents/me/secrets/legacy_network/value");
    expect(response.status).toBe(403);
    expect(JSON.stringify(response.body)).not.toContain(value);
  });

  it("never returns server-owned network state through generic catalog, binding, runtime, or agent API reads", async () => {
    const fixture = await seedAgentRun();
    const svc = secretService(db);
    const value = "paperclip-tailscale-state-v1:fixture-network-state";
    const secret = await svc.createSystemSecret(fixture.companyId, {
      key: "NETWORK_STATE", name: "Network fixture", provider: "local_encrypted", value,
    }, "tailscale_network");
    const app = createApp(fixture);
    const catalog = await request(app).get(`/api/companies/${fixture.companyId}/secrets/catalog`);
    expect(catalog.status).toBe(200);
    expect(catalog.body).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: secret.id })]));
    await expect(svc.createBinding({ companyId: fixture.companyId, secretId: secret.id,
      targetType: "agent", targetId: fixture.agentId, configPath: "env.ANTHROPIC_AUTH_TOKEN" })).rejects.toMatchObject({ status: 403 });
    await expect(svc.resolveSecretValue(fixture.companyId, secret.id, "latest")).rejects.toMatchObject({ status: 403 });
    await expect(svc.resolveAdapterConfigForRuntime(fixture.companyId, {
      env: { ANTHROPIC_AUTH_TOKEN: { type: "secret_ref", secretId: secret.id, version: "latest" } },
    })).rejects.toMatchObject({ status: 403 });
    await db.insert(companySecretBindings).values({ companyId: fixture.companyId, secretId: secret.id,
      targetType: "agent", targetId: fixture.agentId, configPath: "env.ANTHROPIC_AUTH_TOKEN" });
    const response = await request(app).post("/api/agents/me/secrets/network_state/value");
    expect(response.status).toBe(403);
    expect(JSON.stringify(response.body)).not.toContain(value);
    await svc.update(secret.id, { name: "Renamed", providerMetadata: {} });
    await svc.rotate(secret.id, { value: "fixture-rotated-network-state" });
    expect((await svc.getById(secret.id))?.systemPurpose).toBe("tailscale_network");
    await expect(svc.resolveSecretValue(fixture.companyId, secret.id, 1)).rejects.toMatchObject({ status: 403 });
    expect(await svc.resolveSystemSecretValue(fixture.companyId, secret.id, "latest", "tailscale_network", "fixture-network")).toBe("fixture-rotated-network-state");
  });

  it("lists metadata only, reads env and access grants, and audits success and failure", async () => {
    const fixture = await seedAgentRun();
    const svc = secretService(db);
    const envSecret = await svc.create(fixture.companyId, {
      key: "ENV_ONLY_KEY",
      name: "Env only",
      description: "Injected and API-readable",
      provider: "local_encrypted",
      value: "env-secret-value",
    });
    const apiSecret = await svc.create(fixture.companyId, {
      key: "API_ONLY_KEY",
      name: "API only",
      provider: "local_encrypted",
      value: "api-secret-value",
    });
    const unboundSecret = await svc.create(fixture.companyId, {
      key: "UNBOUND_KEY",
      name: "Unbound",
      provider: "local_encrypted",
      value: "unbound-secret-value",
    });
    const projectSecret = await svc.create(fixture.companyId, {
      key: "PROJECT_KEY",
      name: "Project layer",
      provider: "local_encrypted",
      value: "project-secret-value",
    });
    await svc.createBinding({
      companyId: fixture.companyId,
      secretId: envSecret.id,
      targetType: "agent",
      targetId: fixture.agentId,
      configPath: "env.ENV_ONLY_KEY",
    });
    await svc.createBinding({
      companyId: fixture.companyId,
      secretId: apiSecret.id,
      targetType: "agent",
      targetId: fixture.agentId,
      configPath: "access.API_ONLY_KEY",
      projectionClass: "unclassified",
    });
    const projectBinding = await svc.createBinding({
      companyId: fixture.companyId,
      secretId: projectSecret.id,
      targetType: "project",
      targetId: randomUUID(),
      configPath: "env.PROJECT_KEY",
    });
    await db.update(heartbeatRuns).set({
      contextSnapshot: {
        paperclipSecrets: {
          manifest: [{
            bindingId: projectBinding.id,
            secretId: projectSecret.id,
            configPath: projectBinding.configPath,
          }],
        },
      },
    }).where(eq(heartbeatRuns.id, fixture.heartbeatRunId));

    const list = await request(createApp(fixture)).get("/api/agents/me/secrets");
    expect(list.status).toBe(200);
    expect(list.body.secrets).toEqual([
      expect.objectContaining({ key: "api_only_key", delivery: "api", projectionClass: "unclassified" }),
      expect.objectContaining({ key: "env_only_key", delivery: "env" }),
      expect.objectContaining({ key: "project_key", delivery: "env" }),
    ]);
    expect(JSON.stringify(list.body)).not.toContain("secret-value");
    expect(await db.select().from(secretAccessEvents)).toEqual([]);
    expect(await db.select().from(activityLog)).toEqual([
      expect.objectContaining({ action: "secret.access.listed", runId: fixture.heartbeatRunId }),
    ]);

    const fetched = await request(createApp(fixture)).post("/api/agents/me/secrets/env_only_key/value");
    expect(fetched.status).toBe(200);
    expect(fetched.headers["cache-control"]).toBe("no-store");
    expect(fetched.body).toEqual({ key: "env_only_key", value: "env-secret-value", version: 1 });
    const [registeredRun] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, fixture.heartbeatRunId));
    expect(JSON.stringify(registeredRun.contextSnapshot)).not.toContain("env-secret-value");
    expect(registeredRun.contextSnapshot).toMatchObject({
      paperclipSecretRedactions: [expect.objectContaining({ fingerprintSha256: expect.any(String), material: expect.any(Object) })],
    });
    expect(await db.select().from(secretAccessEvents)).toEqual([
      expect.objectContaining({ secretId: envSecret.id, outcome: "success", consumerType: "agent_api" }),
    ]);
    expect(await db.select().from(activityLog)).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "secret.value.read", entityId: envSecret.id }),
    ]));

    const projectFetched = await request(createApp(fixture)).post("/api/agents/me/secrets/project_key/value");
    expect(projectFetched.status).toBe(200);
    expect(projectFetched.body).toEqual({ key: "project_key", value: "project-secret-value", version: 1 });
    expect(await db.select().from(secretAccessEvents)).toEqual(expect.arrayContaining([
      expect.objectContaining({ secretId: projectSecret.id, outcome: "success", consumerType: "agent_api" }),
    ]));

    const denied = await request(createApp(fixture)).post("/api/agents/me/secrets/unbound_key/value");
    expect(denied.status).toBe(403);
    expect(denied.body.details).toMatchObject({
      code: "secret_access_not_granted",
      requestedKey: "unbound_key",
      availableKeys: ["api_only_key", "env_only_key", "project_key"],
    });
    expect(JSON.stringify(denied.body)).not.toContain("unbound-secret-value");
    expect(await db.select().from(activityLog)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        action: "secret.value.denied",
        entityId: fixture.agentId,
        runId: fixture.heartbeatRunId,
        details: expect.objectContaining({ requestedKey: "unbound_key" }),
      }),
    ]));
    expect(await db.select().from(secretAccessEvents)).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ secretId: unboundSecret.id }),
    ]));
    expect(await db.select().from(activityLog)).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "secret.value.read", entityId: unboundSecret.id }),
    ]));
  });

  it("accepts the uppercase key or a unique binding alias and rejects an ambiguous alias", async () => {
    const fixture = await seedAgentRun();
    const svc = secretService(db);
    const seed = await svc.create(fixture.companyId, {
      key: "gateway_seed",
      name: "Gateway seed",
      provider: "local_encrypted",
      value: "gateway-seed-value",
    });
    await svc.createBinding({
      companyId: fixture.companyId,
      secretId: seed.id,
      targetType: "agent",
      targetId: fixture.agentId,
      configPath: "access.WALLET_SEED",
      projectionClass: "unclassified",
    });
    const first = await svc.create(fixture.companyId, { key: "first_dup", name: "First", provider: "local_encrypted", value: "first-dup-value" });
    const second = await svc.create(fixture.companyId, { key: "second_dup", name: "Second", provider: "local_encrypted", value: "second-dup-value" });
    await svc.createBinding({ companyId: fixture.companyId, secretId: first.id, targetType: "agent", targetId: fixture.agentId, configPath: "access.SHARED", projectionClass: "unclassified" });
    await svc.createBinding({ companyId: fixture.companyId, secretId: second.id, targetType: "agent", targetId: fixture.agentId, configPath: "env.SHARED" });

    const upper = await request(createApp(fixture)).post("/api/agents/me/secrets/GATEWAY_SEED/value");
    expect(upper.status).toBe(200);
    expect(upper.body).toEqual({ key: "gateway_seed", value: "gateway-seed-value", version: 1 });

    const alias = await request(createApp(fixture)).post("/api/agents/me/secrets/WALLET_SEED/value");
    expect(alias.status).toBe(200);
    expect(alias.body).toEqual({ key: "gateway_seed", value: "gateway-seed-value", version: 1 });

    const ambiguous = await request(createApp(fixture)).post("/api/agents/me/secrets/shared/value");
    expect(ambiguous.status).toBe(403);
    expect(JSON.stringify(ambiguous.body)).not.toMatch(/first-dup-value|second-dup-value/);
    expect(ambiguous.body.details.availableKeys).toEqual(["first_dup", "gateway_seed", "second_dup"]);
  });

  async function seedDelegation() {
    const main = await seedAgentRun();
    const projectId = randomUUID(), workerId = randomUUID(), issueId = randomUUID(), workerRunId = randomUUID();
    const selectionId = randomUUID();
    await db.update(agents).set({
      adapterType: "ccpocket_bridge", adapterConfig: { role: "main", projectId, provider: "codex" },
      runtimeConfig: { pmDelegation: { version: 2, defaultSelectionId: selectionId, workers: [{
        agentId: workerId, harness: "ccpocket_bridge", selections: [{ id: selectionId, model: "michael-server/codex/test", thinking: "high", permission: "full-access", speed: "standard" }],
      }] } },
    }).where(eq(agents.id, main.agentId));
    await db.insert(agents).values({ id: workerId, companyId: main.companyId, name: "Shared worker", role: "engineer",
      adapterType: "ccpocket_bridge", adapterConfig: { provider: "codex" }, runtimeConfig: { requireProjectWorkspace: true }, status: "idle" });
    await db.insert(projects).values({ id: projectId, companyId: main.companyId, name: "Delegation project", leadAgentId: main.agentId });
    await db.insert(heartbeatRuns).values({ id: workerRunId, companyId: main.companyId, agentId: workerId, status: "running", contextSnapshot: {} });
    await db.insert(issues).values({ id: issueId, companyId: main.companyId, projectId, title: "Worker task", status: "in_progress",
      assigneeAgentId: workerId, createdByAgentId: main.agentId, executionRunId: workerRunId });
    const svc = secretService(db);
    const secret = await svc.create(main.companyId, { key: "API_KEY", name: "API key", provider: "local_encrypted", value: "delegated-test-credential" });
    const binding = await svc.createBinding({ companyId: main.companyId, secretId: secret.id, targetType: "agent", targetId: main.agentId, configPath: "access.API_KEY" });
    const worker = { companyId: main.companyId, agentId: workerId, heartbeatRunId: workerRunId };
    const input = { issueId, workerAgentId: workerId, key: "api_key", reason: "Run the assigned preflight" };
    return { main, worker, secret, binding, input, projectId };
  }

  it("delegates metadata references, pins the version, and allows the exact worker task to fetch without a restart", async () => {
    const f = await seedDelegation();
    const mainApp = createApp(f.main), workerApp = createApp(f.worker);
    expect((await request(workerApp).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
    const grant = await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input);
    expect(grant.status).toBe(201);
    expect(grant.body).toMatchObject({ issueId: f.input.issueId, workerAgentId: f.worker.agentId, key: "api_key", version: 1, delivery: "api" });
    expect(JSON.stringify(grant.body)).not.toContain("delegated-test-credential");
    expect(await db.select().from(secretAccessEvents)).toEqual([]);
    const repeated = await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input);
    expect(repeated.status).toBe(201);
    expect(repeated.body.bindingId).toBe(grant.body.bindingId);
    expect((await request(mainApp).get(`/api/agents/me/secret-delegations?issueId=${f.input.issueId}`)).body.delegations).toEqual([grant.body]);
    expect((await request(workerApp).get(`/api/agents/me/secret-delegations?issueId=${f.input.issueId}`)).status).toBe(403);
    await secretService(db).rotate(f.secret.id, { value: "rotated-test-credential" });
    const list = await request(workerApp).get("/api/agents/me/secrets");
    expect(list.body.secrets).toEqual([expect.objectContaining({ key: "api_key", delivery: "api", versionSelector: 1 })]);
    const value = await request(workerApp).post("/api/agents/me/secrets/api_key/value");
    expect(value.status).toBe(200);
    expect(value.body).toEqual({ key: "api_key", value: "delegated-test-credential", version: 1 });
    expect(await db.select().from(activityLog)).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "secret.worker_delegated", agentId: f.main.agentId, details: expect.objectContaining({ issueId: f.input.issueId }) }),
      expect.objectContaining({ action: "secret.value.read", agentId: f.worker.agentId, details: expect.objectContaining({ issueId: f.input.issueId }) }),
    ]));
    expect(JSON.stringify(await db.select().from(companySecretBindings))).not.toContain("delegated-test-credential");
  });

  it("revokes delegation and source revocation immediately removes worker access", async () => {
    const f = await seedDelegation(), mainApp = createApp(f.main), workerApp = createApp(f.worker);
    const grant = await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input);
    expect(grant.status).toBe(201);
    const workerRevoke = await request(workerApp).delete(`/api/agents/me/secret-delegations/${grant.body.bindingId}`);
    expect(workerRevoke.status).toBe(403);
    expect((await request(mainApp).delete(`/api/agents/me/secret-delegations/${grant.body.bindingId}`)).status).toBe(200);
    expect((await request(workerApp).post("/api/agents/me/secrets/api_key/value")).status).toBe(403);
    expect((await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input)).status).toBe(201);
    await db.delete(companySecretBindings).where(eq(companySecretBindings.id, f.binding.id));
    expect((await request(workerApp).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
    expect((await request(workerApp).post("/api/agents/me/secrets/api_key/value")).status).toBe(403);
  });

  it("never exposes a task grant to another run, task, project, or reassigned worker", async () => {
    const f = await seedDelegation();
    expect((await request(createApp(f.main)).post("/api/agents/me/secret-delegations").send(f.input)).status).toBe(201);
    const otherRunId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: otherRunId, companyId: f.main.companyId, agentId: f.worker.agentId, status: "running", contextSnapshot: { issueId: f.input.issueId } });
    const otherRun = createApp({ ...f.worker, heartbeatRunId: otherRunId });
    expect((await request(otherRun).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
    expect((await request(otherRun).post("/api/agents/me/secrets/api_key/value")).status).toBe(403);
    await db.update(issues).set({ assigneeAgentId: f.main.agentId }).where(eq(issues.id, f.input.issueId));
    expect((await request(createApp(f.worker)).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
  });

  it("denies inaccessible secrets, foreign tasks, unsupported tokens, and workers outside the owner policy", async () => {
    const f = await seedDelegation();
    const foreign = await seedAgentRun();
    const mainApp = createApp(f.main);
    for (const input of [
      { ...f.input, key: "unbound" }, { ...f.input, issueId: randomUUID() },
      { ...f.input, workerAgentId: foreign.agentId },
    ]) expect((await request(mainApp).post("/api/agents/me/secret-delegations").send(input)).status).toBe(403);
    for (const [scope, source] of [
      [{ kind: "task_bridge", parentIssueId: f.input.issueId }, "agent_key"],
      [{ kind: "skill_test", issueId: f.input.issueId }, "agent_jwt"],
      [{ kind: "standard" }, "agent_key"],
    ] as const) expect((await request(createApp(f.main, scope, source)).post("/api/agents/me/secret-delegations").send(f.input)).status).toBe(403);
    const foreignWorker = await request(mainApp).post("/api/agents/me/secret-delegations").send({ ...f.input, workerAgentId: foreign.agentId });
    expect(foreignWorker.body.details).toEqual({ code: "WORKER_SECRET_TASK" });
    await db.update(agents).set({ runtimeConfig: {} }).where(eq(agents.id, f.main.agentId));
    const noPolicy = await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input);
    expect(noPolicy.status).toBe(403);
    expect(noPolicy.body.details).toEqual({ code: "WORKER_SECRET_POLICY" });
    expect(await db.select().from(companySecretBindings)).toHaveLength(1);
  });

  it("checks a shared multi-host worker against the task's routed host, not its base host", async () => {
    const f = await seedDelegation(), mainApp = createApp(f.main), workerApp = createApp(f.worker);
    const main = (await db.select().from(agents).where(eq(agents.id, f.main.agentId)))[0]!;
    await db.update(agents).set({ adapterConfig: { ...main.adapterConfig, hostId: "shopee-d" } }).where(eq(agents.id, f.main.agentId));
    await db.update(agents).set({ adapterConfig: { provider: "codex", hostId: "shopee-e" },
      runtimeConfig: { requireProjectWorkspace: true, bridgeWorkerHostCapacity: { "shopee-d": 2, "shopee-e": 2 } } }).where(eq(agents.id, f.worker.agentId));
    const route = (hostId: string) => ({ adapterConfig: { model: `${hostId}/codex/family:test` } });
    await db.update(issues).set({ assigneeAdapterOverrides: route("shopee-d") }).where(eq(issues.id, f.input.issueId));

    expect((await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input)).status).toBe(201);
    expect((await request(workerApp).post("/api/agents/me/secrets/api_key/value")).status).toBe(200);

    // A run pinned to another host never reads the grant, even if the task setting later points back.
    await db.update(heartbeatRuns).set({ contextSnapshot: { bridgeWorkerRoute: { hostId: "shopee-e", provider: "codex", model: "shopee-e/codex/family:test" } } })
      .where(eq(heartbeatRuns.id, f.worker.heartbeatRunId));
    expect((await request(workerApp).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
    await db.update(heartbeatRuns).set({ contextSnapshot: { bridgeWorkerRoute: { hostId: "shopee-d", provider: "codex", model: "shopee-d/codex/family:test" } } })
      .where(eq(heartbeatRuns.id, f.worker.heartbeatRunId));
    expect((await request(workerApp).get("/api/agents/me/secrets")).body.secrets).toEqual([expect.objectContaining({ key: "api_key" })]);

    await db.update(issues).set({ assigneeAdapterOverrides: route("shopee-e") }).where(eq(issues.id, f.input.issueId));
    expect((await request(workerApp).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
    const otherHost = await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input);
    expect(otherHost.status).toBe(403);
    expect(otherHost.body.details).toMatchObject({ code: "WORKER_SECRET_HOST_MISMATCH" });
    for (const overrides of [null, route("yoyo-server")]) {
      await db.update(issues).set({ assigneeAdapterOverrides: overrides }).where(eq(issues.id, f.input.issueId));
      expect((await request(workerApp).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
      expect((await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input)).status).toBe(403);
    }
  });

  it("withdraws grants when the task completes, the main loses its project, or the source binding changes", async () => {
    const f = await seedDelegation(), workerApp = createApp(f.worker);
    expect((await request(createApp(f.main)).post("/api/agents/me/secret-delegations").send(f.input)).status).toBe(201);
    await db.update(issues).set({ status: "done" }).where(eq(issues.id, f.input.issueId));
    expect((await request(workerApp).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
    await db.update(issues).set({ status: "in_progress" }).where(eq(issues.id, f.input.issueId));
    await db.update(projects).set({ leadAgentId: null }).where(eq(projects.id, f.projectId));
    expect((await request(workerApp).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
    await db.update(projects).set({ leadAgentId: f.main.agentId }).where(eq(projects.id, f.projectId));
    await db.update(companySecretBindings).set({ versionSelector: "1" }).where(eq(companySecretBindings.id, f.binding.id));
    expect((await request(workerApp).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
  });

  it("keeps inherited project grants usable after the main turn ends, but rechecks current main authority", async () => {
    const f = await seedDelegation(), mainApp = createApp(f.main), workerApp = createApp(f.worker);
    await db.update(companySecretBindings).set({ targetType: "project", targetId: f.projectId, configPath: "env.API_KEY" }).where(eq(companySecretBindings.id, f.binding.id));
    await db.update(heartbeatRuns).set({ contextSnapshot: { paperclipSecrets: { manifest: [{ bindingId: f.binding.id }] } } }).where(eq(heartbeatRuns.id, f.main.heartbeatRunId));
    expect((await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input)).status).toBe(201);
    await db.update(heartbeatRuns).set({ status: "succeeded", finishedAt: new Date() }).where(eq(heartbeatRuns.id, f.main.heartbeatRunId));
    expect((await request(workerApp).post("/api/agents/me/secrets/api_key/value")).status).toBe(200);
    expect((await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input)).status).toBe(403);
    await db.update(agents).set({ permissions: { trustPreset: LOW_TRUST_REVIEW_PRESET,
      authorizationPolicy: { trustBoundary: { mode: LOW_TRUST_REVIEW_PRESET, projectIds: [f.projectId] } } } }).where(eq(agents.id, f.main.agentId));
    expect((await request(workerApp).get("/api/agents/me/secrets")).body.secrets).toEqual([]);
  });

  it("serializes concurrent grants, rejects changed versions, and validates receipt identifiers", async () => {
    const f = await seedDelegation(), mainApp = createApp(f.main);
    const responses = await Promise.all([1, 2].map(() => request(mainApp).post("/api/agents/me/secret-delegations").send(f.input)));
    expect(responses.map(r => r.status)).toEqual([201, 201]);
    expect(responses[0].body.bindingId).toBe(responses[1].body.bindingId);
    expect((await db.select().from(activityLog)).filter(row => row.action === "secret.worker_delegated")).toHaveLength(1);
    await secretService(db).rotate(f.secret.id, { value: "new-version-value" });
    expect((await request(mainApp).post("/api/agents/me/secret-delegations").send(f.input)).status).toBe(409);
    expect((await request(mainApp).get("/api/agents/me/secret-delegations?issueId=invalid")).status).toBe(422);
    expect((await request(mainApp).delete("/api/agents/me/secret-delegations/invalid")).status).toBe(422);
  });

  it("fails closed when run redaction registration cannot be persisted", async () => {
    const fixture = await seedAgentRun();
    await expect(createRunSecretRedactionRegistry(db).register(fixture.companyId, randomUUID(), "must-not-return"))
      .rejects.toThrow("Heartbeat run redaction registration failed");
  });

  it("deduplicates concurrent redaction registrations for the same run and value", async () => {
    const fixture = await seedAgentRun();
    const registry = createRunSecretRedactionRegistry(db);

    await Promise.all([
      registry.register(fixture.companyId, fixture.heartbeatRunId, "duplicate-secret"),
      registry.register(fixture.companyId, fixture.heartbeatRunId, "duplicate-secret"),
    ]);

    const [run] = await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, fixture.heartbeatRunId));
    expect(run.contextSnapshot).toMatchObject({
      paperclipSecretRedactions: [expect.objectContaining({ fingerprintSha256: expect.any(String) })],
    });
    expect((run.contextSnapshot as { paperclipSecretRedactions: unknown[] }).paperclipSecretRedactions).toHaveLength(1);
  });

  it("redacts batched runs from projected registries and enforces company scope", async () => {
    const first = await seedAgentRun();
    const foreign = await seedAgentRun();
    const registry = createRunSecretRedactionRegistry(db);
    await registry.register(first.companyId, first.heartbeatRunId, "first-secret-value");
    await registry.register(foreign.companyId, foreign.heartbeatRunId, "foreign-secret-value");
    const runs = [
      { id: first.heartbeatRunId, text: "first-secret-value foreign-secret-value", createdAt: new Date() },
      { id: foreign.heartbeatRunId, text: "foreign-secret-value", createdAt: new Date() },
    ];
    const redacted = await registry.redactForRuns(first.companyId, runs);
    expect(redacted[0].text).toBe(`${REDACTED_EVENT_VALUE} foreign-secret-value`);
    expect(redacted[0].createdAt).toEqual(runs[0].createdAt);
    expect(redacted[1].text).toBe("foreign-secret-value");
    expect(await registry.redactForRun(first.companyId, first.heartbeatRunId, runs[0].text))
      .toBe(redacted[0].text);
  });

  it("drops SQL statement text from run errors on every run read", async () => {
    const fixture = await seedAgentRun();
    const registry = createRunSecretRedactionRegistry(db);
    const legacy = { id: fixture.heartbeatRunId, status: "failed", errorCode: "adapter_failed",
      error: 'Failed query: select "token" from "secrets" where "id" = $1\nparams: sk-secret', resultJson: { failureCause: "40001" } };
    const [listed] = await registry.redactForRuns(fixture.companyId, [legacy]);
    expect(listed).toMatchObject({ id: fixture.heartbeatRunId, error: "Database query failed (40001)", resultJson: { failureCause: "40001" } });
    expect(await registry.redactForRun(fixture.companyId, fixture.heartbeatRunId, legacy))
      .toMatchObject({ error: "Database query failed (40001)" });
    const plain = { id: fixture.heartbeatRunId, error: "Adapter failed" };
    expect((await registry.redactForRuns(fixture.companyId, [plain]))[0]).toEqual(plain);
  });

  it("denies low-trust, task-bridge, and skill-test callers on both routes", async () => {
    const lowTrust = await seedAgentRun({
      trustPreset: LOW_TRUST_REVIEW_PRESET,
      authorizationPolicy: { trustBoundary: { mode: LOW_TRUST_REVIEW_PRESET, projectIds: [randomUUID()] } },
    });
    const standard = await seedAgentRun();
    const cases = [
      { name: "low trust", fixture: lowTrust, scope: { kind: "standard" } as const, source: "agent_jwt" as const },
      { name: "task bridge", fixture: standard, scope: { kind: "task_bridge", parentIssueId: randomUUID() } as const, source: "agent_key" as const },
      { name: "skill test", fixture: standard, scope: { kind: "skill_test", issueId: randomUUID() } as const, source: "agent_jwt" as const },
    ];
    for (const testCase of cases) {
      expect(
        (await request(createApp(testCase.fixture, testCase.scope, testCase.source)).get("/api/agents/me/secrets")).status,
        `${testCase.name} list`,
      ).toBe(403);
      expect(
        (await request(createApp(testCase.fixture, testCase.scope, testCase.source)).post("/api/agents/me/secrets/ANY/value")).status,
        `${testCase.name} fetch`,
      ).toBe(403);
    }
  });
});
