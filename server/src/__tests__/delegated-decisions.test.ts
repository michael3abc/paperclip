import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { agents, chatTaskHandoffs, issueApprovals, approvals, authUsers, budgetIncidents, budgetPolicies, costEvents, companies, companyMemberships, createDb, heartbeatRuns, issues, projects, issueThreadInteractions, agentWakeupRequests } from "@paperclipai/db";
import { startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { approvalRecords, approvalService } from "../services/approvals.js";
import { assertDelegatedDecisionActor, decisionFingerprint, nextDelegatedDecision, routeDelegatedDecision, saveDecisionDelegation } from "../services/delegated-decision-policy.js";
import { issueThreadInteractionService } from "../services/issue-thread-interactions.js";
import { escalateDelegatedRequest, getDelegatedRequest } from "../services/delegated-requests.js";
import { deliverLegacyRuntimeDecision, requestLegacyRuntimeDecision } from "../services/native-runtime/legacy-runtime-decision-bridge.js";
import { budgetService, flushBudgetEvaluationWork } from "../services/budgets.js";
import { delegatedDecisionDelivery } from "../services/delegated-decision-delivery.js";
import { documentService } from "../services/documents.js";
import express, { Router } from "express";
import request from "supertest";
import { registerAgentDelegatedRequestRoutes } from "../routes/agent-delegated-requests.js";
import { errorHandler } from "../middleware/error-handler.js";

describe("Owner-issued layered decision authority", () => {
  let temporary: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let companyId: string, ownerId: string, momoId: string, pmId: string, workerId: string, projectId: string, issueId: string, runId: string;
  beforeAll(async () => {
    temporary = await startEmbeddedPostgresTestDatabase("delegated-decisions-");
    db = createDb(temporary.connectionString, { maxConnections: 4 });
  }, 60_000);
  afterAll(async () => { await db?.$client.end({ timeout: 1 }); await temporary?.cleanup(); });
  beforeEach(async () => {
    [companyId, ownerId, momoId, pmId, workerId, projectId, issueId, runId] = Array.from({ length: 8 }, () => randomUUID());
    await db.insert(companies).values({ id: companyId, name: "Decision qualification", issuePrefix: `D${companyId.slice(0, 6)}` });
    await db.insert(authUsers).values({ id: ownerId, name: "Owner", email: `${ownerId}@example.test`, createdAt: new Date(), updatedAt: new Date() });
    await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: ownerId, membershipRole: "owner" });
    await db.insert(projects).values({ id: projectId, companyId, name: "Scoped project" });
    await db.insert(agents).values([
      { id: momoId, companyId, name: "Delegate", adapterType: "process" },
      { id: pmId, companyId, name: "Requester", adapterType: "process", runtimeConfig: {} },
      { id: workerId, companyId, name: "Shared worker", adapterType: "process", reportsTo: null },
    ]);
    await db.insert(issues).values({ id: issueId, companyId, projectId, title: "Worker execution", assigneeAgentId: workerId });
    await db.insert(heartbeatRuns).values({ id: runId, companyId, agentId: momoId, invocationSource: "on_demand", status: "running" });
  });
  async function activate() {
    return saveDecisionDelegation(db, { companyId, ownerUserId: ownerId, agentId: momoId, baseRevision: null,
      enabled: true, allowSelfApproval: true, scopes: ["task_decisions", "general_approvals", "ordinary_operations", "agent_model_budget", "external_writes"] });
  }
  const fingerprint = () => decisionFingerprint({ kind: "ask_user_questions", payload: { options: ["a", "b"] } });
  type RouteInput = Parameters<typeof routeDelegatedDecision>[1];
  async function route(requesterAgentId: string, reservedReasons: RouteInput["reservedReasons"] = [], extra: Partial<RouteInput> = {}) {
    return routeDelegatedDecision(db, { companyId, issueId, requesterAgentId, sourceRunId: null,
      fingerprint: fingerprint(), createdAt: new Date(), category: "interaction", reservedReasons, ...extra });
  }
  /** A main (Owner 2026-11-14: mains hold all decision authority and handle requests themselves). */
  async function addMain(name = "Main", mainProjectId = projectId) {
    const mainId = randomUUID();
    await db.insert(agents).values({ id: mainId, companyId, name, adapterType: "ccpocket_bridge",
      adapterConfig: { role: "main", projectId: mainProjectId } });
    return mainId;
  }
  async function addLeadMain() {
    const mainId = await addMain();
    await db.update(projects).set({ leadAgentId: mainId }).where(eq(projects.id, projectId));
    return mainId;
  }
  async function runningRun(agentId: string) {
    const id = randomUUID();
    await db.insert(heartbeatRuns).values({ id, companyId, agentId, status: "running" });
    return id;
  }
  it("leaves old requests untouched and never routes to a designated PM", async () => {
    const old = await approvalRecords(db).create(companyId, { type: "approve_ceo_strategy", requestedByAgentId: pmId, payload: { strategy: "existing" } });
    await activate();
    // Without a lead or a main for the task the company delegate (momo) decides.
    expect(await route(workerId)).toMatchObject({ level: "delegate", recipientAgentId: momoId, delegateAgentId: momoId });
    expect(await route(pmId)).toMatchObject({ level: "delegate", recipientAgentId: momoId });
    expect(await route(momoId)).toMatchObject({ level: "delegate", recipientAgentId: momoId });
    expect((await approvalRecords(db).create(companyId, { type: "request_board_approval", requestedByAgentId: workerId,
      payload: { proposal: "No task, no main" } })).delegation).toMatchObject({ level: "delegate", recipientAgentId: momoId });
    expect((await approvalRecords(db).getById(old.id))?.delegation).toBeNull();
    await expect(approvalService(db).approve(old.id, { agentId: momoId, runId, revision: randomUUID() }, "Do not migrate history")).rejects.toThrow();
  });
  it("routes worker requests to the project's lead main and keeps main questions and Agent Chat with the Owner (Owner 2026-11-14)", async () => {
    const mainId = await addLeadMain();
    await activate();
    expect(await route(workerId)).toMatchObject({ level: "pm", recipientAgentId: mainId, projectId, delegateAgentId: momoId, reservedReasons: [] });
    // A designated PM is an ordinary requester now; its project's main decides.
    expect(await route(pmId)).toMatchObject({ level: "pm", recipientAgentId: mainId });
    expect(await route(mainId)).toBeNull();
    expect(await route(mainId, [], { category: "runtime" })).toBeNull();
    // Interaction reservations remain human-owned even when a main exists.
    expect(await route(workerId, ["sensitive_data_export"])).toMatchObject({ level: "human", recipientAgentId: null, reservedReasons: ["sensitive_data_export"] });
    expect(await route(workerId, ["explicit_human", "account_security_expansion"]))
      .toMatchObject({ level: "human", recipientAgentId: null, reservedReasons: ["explicit_human", "account_security_expansion"] });
    // Tool-action confirmations go to the main as well.
    expect(await route(workerId, [], { requiredScopes: ["external_writes"] }))
      .toMatchObject({ level: "pm", recipientAgentId: mainId, requiredScopes: ["task_decisions", "external_writes"] });
    const chatId = randomUUID();
    await db.insert(issues).values({ id: chatId, companyId, projectId, title: "Agent Chat", conversationAgentId: workerId,
      conversationUserId: ownerId, assigneeAgentId: workerId, conversationState: "active" });
    expect(await route(workerId, [], { issueId: chatId })).toBeNull();
    await db.update(projects).set({ leadAgentId: null }).where(eq(projects.id, projectId));
    expect(await route(workerId)).toMatchObject({ level: "delegate", recipientAgentId: momoId });
  });
  it("sends a request without a main to momo, which can resolve it, and keeps reserved reasons with the Owner (Owner 2026-11-14)", async () => {
    await activate();
    // 「「找不到 main 的卡片」或「預算超額審批」改由 momo 決定」
    expect(await route(workerId, ["sensitive_data_export"]))
      .toMatchObject({ level: "human", recipientAgentId: null, reservedReasons: ["sensitive_data_export"] });
    expect(await route(workerId, ["explicit_human"])).toMatchObject({ level: "human", recipientAgentId: null });
    expect(await route(workerId, [], { requiredScopes: ["external_writes"] })).toMatchObject({ level: "delegate", recipientAgentId: momoId });
    const request = await question(workerId);
    expect(request.delegation).toMatchObject({ level: "delegate", recipientAgentId: momoId, projectId });
    const read = await getDelegatedRequest(db, { companyId, agentId: momoId, runId }, "interaction", request.id);
    const answer = await issueThreadInteractionService(db).answerQuestions({ id: issueId, companyId }, request.id,
      { answers: [{ questionId: "plan", optionIds: ["a"] }], delegationRevision: read.revision,
        summaryMarkdown: "No main owns this task; Plan A fits the authorization" }, { agentId: momoId, runId });
    expect(answer).toMatchObject({ status: "answered", resolvedByAgentId: momoId, resolvedByUserId: null });
    // A delegate-level request escalates to the Owner.
    const next = await question(workerId);
    const escalated = await escalateDelegatedRequest(db, { companyId, agentId: momoId, runId }, { kind: "interaction",
      requestId: next.id, revision: next.delegation!.revision, reason: "Needs the Owner" });
    expect(escalated.delegation).toMatchObject({ level: "human", recipientAgentId: null });
  });
  it("without a lead routes to the task's own main, else to the company delegate", async () => {
    await activate();
    const creatorMain = await addMain("Creating main");
    await db.update(issues).set({ createdByAgentId: creatorMain }).where(eq(issues.id, issueId));
    expect(await route(workerId)).toMatchObject({ level: "pm", recipientAgentId: creatorMain, projectId });
    // A lead that is the requester falls through to the task's main.
    await db.update(projects).set({ leadAgentId: workerId }).where(eq(projects.id, projectId));
    expect(await route(workerId)).toMatchObject({ level: "pm", recipientAgentId: creatorMain });
    expect(await route(pmId)).toMatchObject({ level: "pm", recipientAgentId: workerId });
    await db.update(projects).set({ leadAgentId: null }).where(eq(projects.id, projectId));
    // When a non-main created the task, the main whose run created it decides.
    const originMain = await addMain("Origin main"), originRunId = await runningRun(originMain);
    await db.update(issues).set({ createdByAgentId: workerId, originRunId }).where(eq(issues.id, issueId));
    expect(await route(workerId)).toMatchObject({ level: "pm", recipientAgentId: originMain });
    await db.update(issues).set({ originRunId: runId }).where(eq(issues.id, issueId));
    expect(await route(workerId)).toMatchObject({ level: "delegate", recipientAgentId: momoId });
    await db.update(issues).set({ originRunId: "not-a-run-id" }).where(eq(issues.id, issueId));
    expect(await route(workerId)).toMatchObject({ level: "delegate", recipientAgentId: momoId });
    // The project's lead still comes first.
    const leadMain = await addLeadMain();
    await db.update(issues).set({ createdByAgentId: creatorMain }).where(eq(issues.id, issueId));
    expect(await route(workerId)).toMatchObject({ level: "pm", recipientAgentId: leadMain });
  });
  it("lets only the recipient main or project lead decide a PM-level request", async () => {
    const mainId = await addLeadMain();
    await activate();
    const decide = async (agentId: string, context: NonNullable<Awaited<ReturnType<typeof route>>>) =>
      assertDelegatedDecisionActor(db, { companyId, context, agentId, runId: await runningRun(agentId),
        revision: context.revision, fingerprint: fingerprint() });
    const request = (await route(workerId))!;
    await expect(decide(momoId, request)).rejects.toThrow(/not delegated/);
    // A request a previous release addressed to the designated PM is no longer the PM's to decide.
    await expect(decide(pmId, { ...request, recipientAgentId: pmId })).rejects.toThrow(/a main or the project's lead/);
    await expect(decide(mainId, request)).resolves.toMatchObject({ agentId: momoId });
    // Any main may decide what is addressed to it.
    const otherMain = await addMain("Other project's main", randomUUID());
    await expect(decide(otherMain, { ...request, recipientAgentId: otherMain })).resolves.toBeTruthy();
    const formerLeadId = randomUUID();
    await db.insert(agents).values({ id: formerLeadId, companyId, name: "Former lead", adapterType: "process" });
    await db.update(projects).set({ leadAgentId: formerLeadId }).where(eq(projects.id, projectId));
    const leadRequest = (await route(workerId))!;
    expect(leadRequest).toMatchObject({ level: "pm", recipientAgentId: formerLeadId });
    await expect(decide(formerLeadId, leadRequest)).resolves.toBeTruthy();
    await db.update(projects).set({ leadAgentId: mainId }).where(eq(projects.id, projectId));
    await expect(decide(formerLeadId, leadRequest)).rejects.toThrow(/a main or the project's lead/);
    // The main keeps authority without being the lead.
    await db.update(projects).set({ leadAgentId: null }).where(eq(projects.id, projectId));
    await expect(decide(mainId, request)).resolves.toBeTruthy();
  });
  it("requires the human Owner and CAS when changing delegation", async () => {
    await expect(saveDecisionDelegation(db, { companyId, ownerUserId: momoId, agentId: momoId,
      baseRevision: null, enabled: true, allowSelfApproval: true, scopes: ["general_approvals"] })).rejects.toThrow();
    await activate();
    await expect(activate()).rejects.toThrow(/revision/);
  });
  it("permits only the current recipient and escalates straight to the Owner", async () => {
    const mainId = await addLeadMain();
    await activate();
    const request = (await route(workerId))!;
    expect(request.level).toBe("pm");
    await expect(assertDelegatedDecisionActor(db, { companyId, context: request, agentId: momoId, runId,
      revision: request.revision, fingerprint: fingerprint() })).rejects.toThrow();
    const human = nextDelegatedDecision(request);
    expect(human).toMatchObject({ level: "human", recipientAgentId: null, reservedReasons: ["uncertain"] });
    expect(human.revision).not.toBe(request.revision);
    await expect(assertDelegatedDecisionActor(db, { companyId, context: human, agentId: mainId, runId: await runningRun(mainId),
      revision: request.revision, fingerprint: fingerprint() })).rejects.toThrow(/stale/);
    expect(() => nextDelegatedDecision(human)).toThrow();
    // A request still pending at the old company-delegate level also goes to the Owner.
    expect(nextDelegatedDecision({ ...request, level: "delegate", recipientAgentId: momoId }, "major_irreversible_destruction"))
      .toMatchObject({ level: "human", recipientAgentId: null, reservedReasons: ["major_irreversible_destruction"] });
    expect((await route(pmId, ["explicit_human"]))?.level).toBe("human");
  });
  it("records self-approval as an agent and serializes competing decisions", async () => {
    const mainId = await addLeadMain();
    await activate();
    const approval = await approvalRecords(db).create(companyId, { type: "approve_ceo_strategy", requestedByAgentId: mainId, payload: { strategy: "Routine coordination" } });
    const actor = { agentId: mainId, runId: await runningRun(mainId), revision: approval.delegation!.revision };
    const results = await Promise.allSettled([
      approvalService(db).approve(approval.id, actor, "Within the main's authority"),
      approvalService(db).reject(approval.id, actor, "Competing decision"),
    ]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const saved = (await approvalRecords(db).getById(approval.id))!;
    expect(saved.decidedByAgentId).toBe(mainId);
    expect(saved.decidedByUserId).toBeNull();
  });
  it("keeps explicit human gates and blocks stale payloads despite an agent's low-risk label", async () => {
    const mainId = await addLeadMain();
    await activate();
    // Capability expansion with no main to decide stays with the Owner, not the delegate.
    expect((await approvalRecords(db).create(companyId, { type: "hire_agent", requestedByAgentId: momoId,
      payload: { risk: "low", permissions: { admin: true } } })).delegation).toMatchObject({ level: "human", recipientAgentId: null });
    const protectedApproval = await approvalRecords(db).create(companyId, { type: "request_board_approval", requestedByAgentId: mainId,
      payload: { risk: "low", humanOnly: true } });
    expect(protectedApproval.delegation?.level).toBe("human");
    const approval = await approvalRecords(db).create(companyId, { type: "request_board_approval", requestedByAgentId: mainId,
      payload: { proposal: "Routine operation" } });
    await db.update(approvals).set({ payload: { proposal: "Changed operation" } }).where(eq(approvals.id, approval.id));
    await expect(approvalService(db).approve(approval.id, { agentId: mainId, runId: await runningRun(mainId), revision: approval.delegation!.revision },
      "Old answer")).rejects.toThrow(/stale/);
    expect((await approvalRecords(db).getById(approval.id))?.status).toBe("pending");
  });

  async function question(requester: string, humanOnly = false) {
    const sourceRunId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: sourceRunId, companyId, agentId: requester,
      invocationSource: "on_demand", status: "running", contextSnapshot: { issueId } });
    return issueThreadInteractionService(db).create({ id: issueId, companyId }, {
      kind: "ask_user_questions", idempotencyKey: `decision:${sourceRunId}`, sourceRunId,
      continuationPolicy: "none", ...(humanOnly ? { resolverPolicy: "human_only" as const } : {}),
      payload: { version: 1, questionSet: { schema: "paperclip.question_set.v1", title: "Choose the authorized plan",
        questions: [{ id: "plan", prompt: "Which implementation?", required: true, answerMode: "single_select",
          options: [{ id: "a", label: "Plan A" }, { id: "b", label: "Plan B" }] }] } },
    }, { agentId: requester, runId: sourceRunId });
  }

  function http(actor = { type: "agent", companyId, agentId: momoId, runId } as express.Request["actor"]) {
    const app = express();
    app.use(express.json(), (req, _res, next) => { req.actor = actor; next(); });
    const router = Router();
    registerAgentDelegatedRequestRoutes(router, db);
    app.use("/api", router);
    app.use(errorHandler);
    return request(app);
  }
  const delegatedPath = "/api/agents/me/delegated-requests";
  async function delegatedFixture(kind: "interaction" | "approval") {
    await activate();
    return kind === "interaction" ? question(workerId)
      : approvalRecords(db).create(companyId, { type: "request_board_approval", requestedByAgentId: workerId,
        payload: { proposal: "Review scoped work" } });
  }
  it.each(["interaction", "approval"] as const)("exposes authorized HTTP list/get/escalate for %s with current templates and audit", async kind => {
    const card = await delegatedFixture(kind);
    const path = `${delegatedPath}/${kind}/${card.id}`;
    expect((await http().get(delegatedPath).expect(200)).body).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind, requestId: card.id, revision: card.delegation!.revision }),
    ]));
    const detail = (await http().get(path).expect(200)).body;
    expect(detail).toMatchObject({ kind, revision: card.delegation!.revision, request: { id: card.id } });
    expect(detail.replyTemplates[0]).toMatchObject({ method: "POST", reasonField: kind === "interaction" ? "summaryMarkdown" : "decisionNote",
      path: kind === "interaction" ? `/api/issues/${issueId}/interactions/${card.id}/respond` : `/api/approvals/${card.id}/approve`,
      body: { delegationRevision: card.delegation!.revision } });
    if (kind === "interaction") {
      expect(detail.sources[0]).toMatchObject({ id: issueId, assigneeAgentId: workerId });
      expect(detail.replyTemplates[0].body.answers).toEqual([{ questionId: "plan", optionIds: ["a"] }]);
    }
    await http().post(`${path}/escalate`).send({ revision: detail.revision, reason: "Cannot override identity", runId: randomUUID() }).expect(400);
    await http().post(`${path}/escalate`).send({ revision: randomUUID(), reason: "Stale" }).expect(409);
    const escalated = (await http().post(`${path}/escalate`).send({ revision: detail.revision, reason: "Owner must decide" }).expect(200)).body;
    expect(escalated.delegation).toMatchObject({ level: "human", recipientAgentId: null });
    const { activityLog } = await import("@paperclipai/db");
    const audit = await db.select().from(activityLog).where(eq(activityLog.entityId, card.id));
    expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({ action: "delegation.escalated", actorId: momoId, runId })]));
    await http().get(path).expect(403);
    expect((await db.select().from(issues).where(eq(issues.id, issueId)))[0].assigneeAgentId).toBe(workerId);
  });
  it.each(["interaction", "approval"] as const)("rejects other agents, companies, board and absent/terminal runs over HTTP for %s", async kind => {
    const card = await delegatedFixture(kind);
    const path = `${delegatedPath}/${kind}/${card.id}`;
    for (const actor of [
      { type: "agent" as const, companyId, agentId: workerId, runId: await runningRun(workerId) },
      { type: "agent" as const, companyId: randomUUID(), agentId: momoId, runId },
      { type: "agent" as const, companyId, agentId: momoId },
      { type: "agent" as const, companyId, agentId: momoId, runId: randomUUID() },
      { type: "board" as const, userId: ownerId, companyIds: [companyId] },
    ]) {
      expect((await http(actor).get(path)).status).toBeOneOf([403, 404]);
      expect((await http(actor).post(`${path}/escalate`).send({ revision: card.delegation!.revision, reason: "No authority" })).status).toBeOneOf([403, 404]);
      const list = await http(actor).get(delegatedPath);
      // A different running agent may list its own empty inbox; never this card.
      if (list.status === 200) expect(list.body).toEqual([]);
      else expect(list.status).toBe(403);
    }
    await db.update(heartbeatRuns).set({ status: "succeeded" }).where(eq(heartbeatRuns.id, runId));
    await http().get(delegatedPath).expect(403);
    await http().get(path).expect(403);
    await http().post(`${path}/escalate`).send({ revision: card.delegation!.revision, reason: "Finished run" }).expect(403);
  });
  it("rejects revoked grants for HTTP discovery and mutations", async () => {
    const card = await delegatedFixture("interaction");
    await saveDecisionDelegation(db, { companyId, ownerUserId: ownerId, agentId: momoId,
      baseRevision: card.delegation!.grantRevision, enabled: false, allowSelfApproval: true, scopes: ["task_decisions"] });
    const path = `${delegatedPath}/interaction/${card.id}`;
    // Discovery lists only cards this agent can still decide; the card itself stays denied.
    expect((await http().get(delegatedPath).expect(200)).body).toEqual([]);
    await http().get(path).expect(403);
    await http().post(`${path}/escalate`).send({ revision: card.delegation!.revision, reason: "Revoked" }).expect(403);
  });
  it("keeps current cards listable when an older pending card's grant changed", async () => {
    const stale = await delegatedFixture("interaction");
    // Saving delegation settings bumps the grant revision without restamping pending cards.
    await saveDecisionDelegation(db, { companyId, ownerUserId: ownerId, agentId: momoId,
      baseRevision: stale.delegation!.grantRevision, enabled: true, allowSelfApproval: true,
      scopes: ["task_decisions", "general_approvals", "ordinary_operations", "agent_model_budget", "external_writes"] });
    const current = await question(workerId);
    expect(current.delegation!.grantRevision).not.toBe(stale.delegation!.grantRevision);
    const listed = (await http().get(delegatedPath).expect(200)).body as { requestId: string }[];
    expect(listed.map(row => row.requestId)).toEqual([current.id]);
    await http().get(`${delegatedPath}/interaction/${stale.id}`).expect(403);
    await http().get(`${delegatedPath}/interaction/${current.id}`).expect(200);
  });
  it("hides cross-company requests even from an otherwise valid running actor", async () => {
    const card = await delegatedFixture("interaction");
    const foreignCompany = randomUUID(), foreignAgent = randomUUID(), foreignRun = randomUUID();
    await db.insert(companies).values({ id: foreignCompany, name: "Other company", issuePrefix: `F${foreignCompany.slice(0, 6)}` });
    await db.insert(agents).values({ id: foreignAgent, companyId: foreignCompany, name: "Other main", adapterType: "process" });
    await db.insert(heartbeatRuns).values({ id: foreignRun, companyId: foreignCompany, agentId: foreignAgent, status: "running" });
    const caller = { type: "agent" as const, companyId: foreignCompany, agentId: foreignAgent, runId: foreignRun };
    expect((await http(caller).get(delegatedPath).expect(200)).body).toEqual([]);
    const path = `${delegatedPath}/interaction/${card.id}`;
    await http(caller).get(path).expect(404);
    await http(caller).post(`${path}/escalate`).send({ revision: card.delegation!.revision, reason: "Other company" }).expect(404);
  });
  it("names summaryMarkdown in the delegated respond denial and does not accept reason as an alias", async () => {
    const card = await delegatedFixture("interaction");
    const respond = (data: Record<string, unknown>) => issueThreadInteractionService(db).answerQuestions({ id: issueId, companyId }, card.id,
      { answers: [{ questionId: "plan", optionIds: ["a"] }], delegationRevision: card.delegation!.revision, ...data }, { agentId: momoId, runId });
    for (const data of [{}, { reason: "Wrong field" }, { summaryMarkdown: "x".repeat(4001) }])
      await expect(respond(data)).rejects.toMatchObject({ status: 403, message: "A delegated decision requires a bounded reason in summaryMarkdown" });
    expect(await respond({ summaryMarkdown: "Plan A fits the source evidence" })).toMatchObject({ status: "answered" });
  });
  it.each(["approve", "reject"] as const)("names decisionNote in delegated approval %s denials", async action => {
    const card = await delegatedFixture("approval");
    await expect(approvalService(db)[action](card.id, { agentId: momoId, runId, revision: card.delegation!.revision }))
      .rejects.toMatchObject({ status: 403, message: "A delegated approval requires a decision reason in decisionNote" });
  });
  it.each(["accept", "reject", "verdicts"] as const)("requires reason for delegated %s and returns the original route template", async action => {
    await activate();
    const svc = issueThreadInteractionService(db);
    const card = await svc.create({ id: issueId, companyId }, action === "verdicts" ? {
      kind: "request_item_verdicts", continuationPolicy: "none",
      payload: { version: 1, prompt: "Review output", items: [{ id: "output", label: "Output" }] },
    } : {
      kind: "request_confirmation", continuationPolicy: "none",
      payload: { version: 1, prompt: "Confirm implementation" },
    }, { agentId: workerId });
    const path = `${delegatedPath}/interaction/${card.id}`;
    const detail = (await http().get(path).expect(200)).body;
    expect(detail.replyTemplates).toEqual(expect.arrayContaining([expect.objectContaining({
      path: `/api/issues/${issueId}/interactions/${card.id}/${action}`, reasonField: "reason",
    })]));
    const issue = { id: issueId, companyId, projectId, goalId: null };
    const decide = (reason?: string) => action === "accept"
      ? svc.acceptInteraction(issue, card.id, { delegationRevision: card.delegation!.revision, reason }, { agentId: momoId, runId })
      : action === "reject" ? svc.rejectInteraction(issue, card.id, { delegationRevision: card.delegation!.revision, reason }, { agentId: momoId, runId })
        : svc.submitItemVerdicts(issue, card.id, { delegationRevision: card.delegation!.revision, reason,
          verdicts: [{ id: "output", verdict: "approve" }] }, { agentId: momoId, runId });
    await expect(decide()).rejects.toMatchObject({ status: 403, message: "A delegated decision requires a bounded reason in reason" });
    await decide("The original evidence supports this decision");
  });
  it("returns a directly usable text-answer template", async () => {
    await activate();
    const card = await issueThreadInteractionService(db).create({ id: issueId, companyId }, {
      kind: "ask_user_questions", continuationPolicy: "none", payload: { version: 1,
        questionSet: { schema: "paperclip.question_set.v1", questions: [
          { id: "explanation", prompt: "Explain the decision", required: true, answerMode: "text" },
        ] } },
    }, { agentId: workerId });
    const detail = (await http().get(`${delegatedPath}/interaction/${card.id}`).expect(200)).body;
    expect(detail.replyTemplates[0].body.answers).toEqual([
      { questionId: "explanation", optionIds: ["paperclip_text_answer"], otherText: "<answer text>" },
    ]);
    expect(await issueThreadInteractionService(db).answerQuestions({ id: issueId, companyId }, card.id,
      detail.replyTemplates[0].body, { agentId: momoId, runId })).toMatchObject({ status: "answered" });
  });

  it("routes a PM question to the lead main without a worker lookup and returns source context", async () => {
    const mainId = await addLeadMain();
    await activate();
    const mainRunId = await runningRun(mainId);
    const request = await question(pmId);
    expect(request.delegation).toMatchObject({ level: "pm", recipientAgentId: mainId });
    expect(request.addresseeUserId).toBeNull();
    const read = await getDelegatedRequest(db, { companyId, agentId: mainId, runId: mainRunId }, "interaction", request.id);
    expect(read.sources[0]).toMatchObject({ id: issueId, assigneeAgentId: workerId });
    const answer = await issueThreadInteractionService(db).answerQuestions({ id: issueId, companyId }, request.id,
      { answers: [{ questionId: "plan", optionIds: ["b"] }], delegationRevision: read.revision,
        summaryMarkdown: "Plan B fits the current authorization" }, { agentId: mainId, runId: mainRunId });
    expect(answer).toMatchObject({ status: "answered", resolvedByAgentId: mainId, resolvedByUserId: null });
    expect((await db.select().from(issues).where(eq(issues.id, issueId)))[0]?.assigneeAgentId).toBe(workerId);
    await expect(issueThreadInteractionService(db).answerQuestions({ id: issueId, companyId }, request.id,
      { answers: [{ questionId: "plan", optionIds: ["a"] }], delegationRevision: read.revision },
      { agentId: mainId, runId: mainRunId })).rejects.toThrow();
  });

  it("escalates a worker request from the lead main straight to the Owner and rejects the old revision", async () => {
    const mainId = await addLeadMain();
    await activate();
    const mainRunId = await runningRun(mainId);
    const request = await question(workerId, true);
    expect(request.delegation).toMatchObject({ level: "pm", recipientAgentId: mainId });
    const actor = { companyId, agentId: mainId, runId: mainRunId };
    const human = await escalateDelegatedRequest(db, actor, { kind: "interaction", requestId: request.id,
      revision: request.delegation!.revision, reason: "Missing Owner intent" });
    expect(human.delegation).toMatchObject({ level: "human", recipientAgentId: null, reservedReasons: ["uncertain"] });
    await expect(escalateDelegatedRequest(db, actor, { kind: "interaction", requestId: request.id,
      revision: request.delegation!.revision, reason: "Duplicate event" })).rejects.toThrow();
    const [saved] = await db.select().from(issueThreadInteractions).where(eq(issueThreadInteractions.id, request.id));
    expect(saved).toMatchObject({ status: "pending", addresseeUserId: ownerId });
    expect((await db.select().from(issues).where(eq(issues.id, issueId)))[0]?.assigneeAgentId).toBe(workerId);
  });

  it("lets the main answer a worker's explicit human request while retaining its provenance", async () => {
    const mainId = await addLeadMain();
    await activate();
    const request = await question(pmId, true);
    expect(request).toMatchObject({ requestedResolverPolicy: "human_only", resolverPolicyProvenance: "explicit",
      effectiveResolverPolicy: "anyone", effectiveResolverPolicySource: "company_delegation",
      addresseeAgentId: mainId, addresseeUserId: null,
      delegation: { level: "pm", recipientAgentId: mainId, reservedReasons: [] } });
    const answered = await issueThreadInteractionService(db).answerQuestions({ id: issueId, companyId }, request.id,
      { answers: [{ questionId: "plan", optionIds: ["a"] }], delegationRevision: request.delegation!.revision,
        summaryMarkdown: "Plan A uses the authorized implementation" },
      { agentId: mainId, runId: await runningRun(mainId) });
    expect(answered).toMatchObject({ status: "answered", resolvedByAgentId: mainId, resolvedByUserId: null });
  });

  it.each(["human_only", "board_only"] as const)("routes explicit %s worker confirmations to the main", async resolverPolicy => {
    const mainId = await addLeadMain();
    await activate();
    const request = await issueThreadInteractionService(db).create({ id: issueId, companyId }, {
      kind: "request_confirmation", resolverPolicy, continuationPolicy: "none",
      payload: { version: 1, prompt: "Choose whether the existing plan is sufficient" },
    }, { agentId: workerId });
    expect(request).toMatchObject({ requestedResolverPolicy: "human_only", resolverPolicyProvenance: "explicit",
      delegation: { level: "pm", recipientAgentId: mainId, reservedReasons: [] } });
    expect(await issueThreadInteractionService(db).acceptInteraction({ id: issueId, companyId, projectId, goalId: null }, request.id,
      { delegationRevision: request.delegation!.revision, reason: "The plan fits the existing task authorization" },
      { agentId: mainId, runId: await runningRun(mainId) }))
      .toMatchObject({ interaction: { status: "accepted", resolvedByAgentId: mainId } });
  });

  it.each(["cap", "defaultPolicy"] as const)("keeps a company human-only %s with the Owner even when the worker also asks", async key => {
    await addLeadMain();
    await activate();
    await db.update(companies).set({ interactionResolverGovernance: { ask_user_questions: { [key]: "human_only" } } })
      .where(eq(companies.id, companyId));
    for (const explicit of [false, true]) {
      expect(await question(workerId, explicit)).toMatchObject({ effectiveResolverPolicy: "human_only",
        addresseeUserId: ownerId, delegation: { level: "human", recipientAgentId: null, reservedReasons: ["explicit_human"] } });
    }
  });

  it("keeps human-only kind defaults with the Owner", async () => {
    await addLeadMain();
    await activate();
    const request = await issueThreadInteractionService(db).createConnectionIntent({ id: issueId, companyId }, {
      sourceRunId: await runningRun(workerId), addresseeUserId: ownerId, idempotencyKey: randomUUID(),
      payload: { version: 1, serviceSlug: "notion", serviceName: "Notion", serviceLogoUrl: null,
        requestingAgentId: workerId, requestingAgentName: "Worker", phase: "requested" },
    });
    expect(request).toMatchObject({ requestedResolverPolicy: "human_only", effectiveResolverPolicy: "human_only",
      addresseeUserId: ownerId, addresseeAgentId: null, delegation: null });
  });

  it.each(["explicit_human", "major_irreversible_destruction", "sensitive_data_export", "account_security_expansion", "delegation_change", "uncertain"] as const)(
    "preserves the server reservation %s on an explicit worker request", async reason => {
      await addLeadMain();
      await activate();
      const request = await issueThreadInteractionService(db).create({ id: issueId, companyId }, {
        kind: "request_confirmation", resolverPolicy: "human_only", continuationPolicy: "none",
        payload: { version: 1, prompt: "Reserved operation" },
      }, { agentId: workerId }, { decisionReservedReasons: [reason] });
      expect(request.delegation).toMatchObject({ level: "human", recipientAgentId: null, reservedReasons: [reason] });
    });

  it("keeps governed tool and secret confirmations human-only, including explicit requests", async () => {
    await addLeadMain();
    await activate();
    const governedPayloads = [
      { toolAction: { version: 1 as const, actionRequestId: randomUUID(), invocationId: randomUUID(), toolName: "provider.action",
        toolDisplayName: "Provider action", connectionId: null, applicationId: null, appDisplayName: null,
        risk: "write" as const, previewMarkdown: "Run action", argumentsSummaryJson: "{}", argumentsHash: "a".repeat(64), expiresAt: null } },
      { secretProposal: { version: 1 as const, proposalId: randomUUID(), sourceSecretLabel: "test/source", configPath: "access.TEST",
        targetAgentId: workerId, targetAgentName: "Worker", justification: "Test boundary", expiresAt: new Date(Date.now() + 60_000).toISOString() } },
    ];
    for (const payload of governedPayloads) {
      for (const resolverPolicy of [undefined, "human_only"] as const) {
        const request = await issueThreadInteractionService(db).create({ id: issueId, companyId }, {
          kind: "request_confirmation", resolverPolicy, continuationPolicy: "none",
          payload: { version: 1, prompt: "Governed operation", ...payload },
        }, { agentId: workerId });
        expect(request.delegation).toMatchObject({ level: "human", recipientAgentId: null });
      }
    }
    const ordinary = await issueThreadInteractionService(db).create({ id: issueId, companyId }, {
      kind: "request_confirmation", continuationPolicy: "none",
      payload: { version: 1, prompt: "Ordinary authorized operation", ...governedPayloads[0] },
    }, { agentId: workerId }, { delegateOrdinaryToolAction: true });
    expect(ordinary.delegation).toMatchObject({ level: "pm", requiredScopes: ["task_decisions", "external_writes"] });
  });

  it("keeps required quality review human-only even with a project main", async () => {
    await addLeadMain();
    await activate();
    await db.update(issues).set({ executionPolicy: { requiredQualityReview: { version: 1, deliverables: [{ key: "copy", label: "Copy" }] } } })
      .where(eq(issues.id, issueId));
    const saved = await documentService(db).upsertIssueDocument({ issueId, key: "copy", title: "Copy", body: "Draft",
      format: "markdown", baseRevisionId: null, createdByUserId: ownerId });
    const request = await issueThreadInteractionService(db).create({ id: issueId, companyId }, {
      kind: "request_confirmation", resolverPolicy: "human_only",
      payload: { version: 1, prompt: "Review required output", qualityReview: { key: "copy" },
        target: { type: "issue_document", key: "copy", revisionId: saved.document.latestRevisionId! } },
    }, { agentId: workerId });
    expect(request.delegation).toMatchObject({ level: "human", recipientAgentId: null });
  });

  it("keeps explicit worker requests human-owned without a main and leaves main and Chat questions alone", async () => {
    await activate();
    expect((await question(workerId, true)).delegation).toMatchObject({ level: "human", recipientAgentId: null });
    const mainId = await addLeadMain();
    expect(await question(mainId, true)).toMatchObject({ delegation: null, effectiveResolverPolicy: "human_only" });
    await db.update(issues).set({ conversationAgentId: workerId, conversationUserId: ownerId, conversationState: "active" })
      .where(eq(issues.id, issueId));
    expect(await question(workerId, true)).toMatchObject({ delegation: null, effectiveResolverPolicy: "human_only", addresseeUserId: ownerId });
  });

  it("does not reroute old human-only cards on idempotent creation after delegation is enabled", async () => {
    await addLeadMain();
    const request = await question(workerId, true);
    expect(request.delegation).toBeNull();
    await activate();
    if (request.kind !== "ask_user_questions") throw new Error("Expected question");
    const replay = await issueThreadInteractionService(db).create({ id: issueId, companyId }, {
      kind: "ask_user_questions", idempotencyKey: request.idempotencyKey!, sourceRunId: request.sourceRunId!,
      resolverPolicy: "human_only", continuationPolicy: "none", payload: request.payload,
    }, { agentId: workerId, runId: request.sourceRunId! });
    expect(replay).toMatchObject({ id: request.id, delegation: null, effectiveResolverPolicy: "human_only" });
  });

  it("returns plan Allow from the lead main to the original live provider callback without changing worker checkout", async () => {
    const mainId = await addLeadMain();
    await activate();
    const mainRunId = randomUUID(), workerRunId = randomUUID();
    await db.insert(heartbeatRuns).values([
      { id: mainRunId, companyId, agentId: mainId, invocationSource: "on_demand", status: "running" },
      { id: workerRunId, companyId, agentId: workerId, invocationSource: "on_demand", status: "running", contextSnapshot: { issueId } },
    ]);
    await db.update(issues).set({ executionRunId: workerRunId, status: "in_progress" }).where(eq(issues.id, issueId));
    let acknowledge!: () => void;
    const responseDelivery = new Promise<void>(resolve => { acknowledge = resolve; });
    const controller = new AbortController();
    const callback = requestLegacyRuntimeDecision(db, { companyId, issueId, agentId: workerId, runId: workerRunId }, {
      kind: "permission", requestId: "plan-allow", signal: controller.signal, responseDelivery,
      request: { toolCall: { name: "ExitPlanMode", rawInput: { plan: "Use the existing test fixture" } } },
    });
    let request!: Awaited<ReturnType<ReturnType<typeof issueThreadInteractionService>["listForIssue"]>>[number];
    try {
      await vi.waitFor(async () => {
        request = (await issueThreadInteractionService(db).listForIssue(issueId))[0]!;
        expect(request?.delegation?.recipientAgentId).toBe(mainId);
      });
      const answered = await issueThreadInteractionService(db).answerQuestions({ id: issueId, companyId }, request.id, {
        answers: [{ questionId: "decision", optionIds: ["accept"] }], delegationRevision: request.delegation!.revision,
        summaryMarkdown: "The plan stays within the authorized test scope",
      }, { agentId: mainId, runId: mainRunId });
      if (answered.kind !== "ask_user_questions") throw new Error("Expected provider question");
      const delivered = deliverLegacyRuntimeDecision(db, answered);
      expect(await callback).toEqual({ outcome: "allow_once" });
      acknowledge();
      expect(await delivered).toBe("queued");
      const [source] = await db.select().from(issues).where(eq(issues.id, issueId));
      expect(source).toMatchObject({ assigneeAgentId: workerId, executionRunId: workerRunId });
    } finally { controller.abort(); acknowledge(); await callback.catch(() => {}); }
  });

  it("approves an ordinary hire and board operation with agent attribution", async () => {
    const mainId = await addLeadMain();
    await activate();
    const mainRunId = await runningRun(mainId), workerRunId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: workerRunId, companyId, agentId: workerId, status: "running", contextSnapshot: { issueId } });
    const hiredId = randomUUID();
    await db.insert(agents).values({ id: hiredId, companyId, name: "Isolated pending hire", adapterType: "process",
      status: "pending_approval", lifecycleState: "pending_approval" });
    const hire = await approvalRecords(db).create(companyId, { type: "hire_agent", requestedByAgentId: mainId,
      payload: { agentId: hiredId, name: "Isolated pending hire", adapterType: "process" } });
    expect(hire.delegation).toMatchObject({ level: "pm", recipientAgentId: mainId });
    const result = await approvalService(db).approve(hire.id,
      { agentId: mainId, runId: mainRunId, revision: hire.delegation!.revision }, "Ordinary zero-cost test agent");
    expect(result.approval).toMatchObject({ status: "approved", decidedByAgentId: mainId, decidedByUserId: null });
    const [hired] = await db.select().from(agents).where(eq(agents.id, hiredId));
    expect(hired?.lifecycleState).toBe("preparing");
    const board = await approvalRecords(db).create(companyId, { type: "request_board_approval", requestedByAgentId: workerId,
      payload: { proposal: "Coordinate the two existing test projects" } }, { runId: workerRunId });
    expect((await approvalService(db).approve(board.id, { agentId: mainId, runId: mainRunId, revision: board.delegation!.revision },
      "Within ordinary operations")).approval.decidedByAgentId).toBe(mainId);
  });

  it("routes budget approvals to momo, resolves them through the formal policy and preserves a manual project hold", async () => {
    await addLeadMain();
    await activate();
    const service = budgetService(db);
    await db.update(projects).set({ pauseReason: "manual", pausedAt: new Date() }).where(eq(projects.id, projectId));
    await db.insert(budgetPolicies).values({ companyId, scopeType: "project", scopeId: projectId,
      metric: "billed_cents", windowKind: "lifetime", amount: 100, hardStopEnabled: true, notifyEnabled: true, isActive: true });
    const [event] = await db.insert(costEvents).values({ companyId, agentId: workerId, projectId,
      provider: "fixture", biller: "fixture", billingType: "metered_api", model: "offline", inputTokens: 1,
      outputTokens: 1, costCents: 125, occurredAt: new Date() }).returning();
    await service.evaluateCostEvent(event!);
    await flushBudgetEvaluationWork(db, { companyId });
    const incident = (await db.select().from(budgetIncidents).where(eq(budgetIncidents.companyId, companyId)))
      .find(row => row.thresholdType === "hard")!;
    expect(incident.approvalId).toBeTruthy();
    const approval = (await approvalRecords(db).getById(incident.approvalId!))!;
    // No requester and no task, even in a project with a main: the company delegate (momo) decides.
    expect(approval.delegation).toMatchObject({ level: "delegate", recipientAgentId: momoId, reservedReasons: [], requiredScopes: ["general_approvals", "agent_model_budget"] });
    const result = await approvalService(db).approve(approval.id,
      { agentId: momoId, runId, revision: approval.delegation!.revision }, "Authorized simulated budget adjustment",
      { action: "raise_budget_and_resume", amount: 175 });
    expect(result.approval).toMatchObject({ status: "approved", decidedByAgentId: momoId, decidedByUserId: null });
    expect((await db.select().from(budgetPolicies).where(eq(budgetPolicies.companyId, companyId)))[0]?.amount).toBe(175);
    expect((await db.select().from(projects).where(eq(projects.id, projectId)))[0]?.pauseReason).toBe("manual");
  });

  it("preserves an unavailable main's pending request with its delivery error", async () => {
    const mainId = await addLeadMain();
    await activate();
    const blocked = await question(pmId);
    await db.insert(issues).values({ id: randomUUID(), companyId, title: "Main conversation",
      conversationAgentId: mainId, conversationUserId: ownerId, assigneeAgentId: mainId, conversationState: "active" });
    const unavailable = delegatedDecisionDelivery(db, { wakeup: async () => { throw new Error("main_assignment_unavailable"); } });
    await unavailable.sweep();
    const [saved] = await db.select().from(issueThreadInteractions).where(eq(issueThreadInteractions.id, blocked.id));
    expect(saved).toMatchObject({ status: "pending", delegation: { level: "pm", recipientAgentId: mainId, deliveryError: "main_assignment_unavailable" } });
  });
  it("lets a main approve its own ordinary requests but keeps explicit human gates", async () => {
    const mainId = await addLeadMain();
    await activate();
    const mainRunId = await runningRun(mainId);
    const request = await approvalRecords(db).create(companyId, { type: "request_board_approval", requestedByAgentId: mainId,
      payload: { proposal: "Use the approved shared worker and existing project budget" } });
    expect(request.delegation).toMatchObject({ level: "pm", projectId, recipientAgentId: mainId, delegateAgentId: momoId, reservedReasons: [] });
    expect((await approvalService(db).approve(request.id, { agentId: mainId, runId: mainRunId, revision: request.delegation!.revision },
      "Within the main's project authority")).approval).toMatchObject({ status: "approved", decidedByAgentId: mainId, decidedByUserId: null });
    const human = await approvalRecords(db).create(companyId, { type: "request_board_approval", requestedByAgentId: mainId,
      payload: { proposal: "Owner decides this one", humanOnly: true } });
    expect(human.delegation).toMatchObject({ level: "human", recipientAgentId: null, reservedReasons: ["explicit_human"] });
    await expect(approvalService(db).approve(human.id, { agentId: mainId, runId: mainRunId, revision: human.delegation!.revision },
      "Not the main's call")).rejects.toThrow();
    // A worker's approval in the project goes to its lead main as well.
    const workerRunId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: workerRunId, companyId, agentId: workerId, status: "running", contextSnapshot: { issueId } });
    const workerApproval = await approvalRecords(db).create(companyId, { type: "request_board_approval", requestedByAgentId: workerId,
      payload: { proposal: "Worker asks for an ordinary operation" } }, { runId: workerRunId });
    expect(workerApproval.delegation).toMatchObject({ level: "pm", projectId, recipientAgentId: mainId });
  });
  it("lets the lead main approve a worker's permission grant while other actors keep the reserved-reason gate", async () => {
    const mainId = await addLeadMain();
    await activate();
    const mainRunId = await runningRun(mainId), workerRunId = randomUUID();
    await db.insert(heartbeatRuns).values({ id: workerRunId, companyId, agentId: workerId, status: "running", contextSnapshot: { issueId } });
    const requestGrant = (proposal: string) => approvalRecords(db).create(companyId, { type: "request_board_approval", requestedByAgentId: workerId,
      payload: { proposal, permissions: { repositoryAdmin: true } } }, { runId: workerRunId });
    const grant = await requestGrant("Grant the worker repository admin for this project");
    expect(grant.delegation).toMatchObject({ level: "pm", recipientAgentId: mainId, reservedReasons: [] });
    await expect(approvalService(db).approve(grant.id, { agentId: momoId, runId, revision: grant.delegation!.revision },
      "Not the recipient")).rejects.toThrow(/human Owner/);
    expect((await approvalService(db).approve(grant.id, { agentId: mainId, runId: mainRunId, revision: grant.delegation!.revision },
      "The main owns this project's access")).approval).toMatchObject({ status: "approved", decidedByAgentId: mainId, decidedByUserId: null });
    // Escalation goes to the Owner, never the company delegate.
    const escalated = await requestGrant("Grant the worker repository admin for another tool");
    const next = await escalateDelegatedRequest(db, { companyId, agentId: mainId, runId: mainRunId }, { kind: "approval",
      requestId: escalated.id, revision: escalated.delegation!.revision, reason: "The Owner should decide" });
    expect(next.delegation).toMatchObject({ level: "human", recipientAgentId: null });
    // A request still pending at the old company-delegate level keeps the full reserved-reason gate.
    const legacy = await requestGrant("Grant the worker repository admin for a third tool");
    await db.update(approvals).set({ delegation: { ...legacy.delegation!, level: "delegate", recipientAgentId: momoId } })
      .where(eq(approvals.id, legacy.id));
    await expect(approvalService(db).approve(legacy.id, { agentId: momoId, runId, revision: legacy.delegation!.revision },
      "Delegate tries")).rejects.toThrow(/human Owner/);
    expect((await approvalRecords(db).getById(legacy.id))?.status).toBe("pending");
  });
  it("retries a dropped delivery with backoff and a fresh receipt key, then clears the failure", async () => {
    const mainId = await addLeadMain();
    await activate();
    const request = await question(workerId), conversationId = randomUUID();
    await db.insert(issues).values({ id: conversationId, companyId, projectId, title: "Main conversation", conversationAgentId: mainId,
      conversationUserId: ownerId, assigneeAgentId: mainId, conversationState: "waiting", status: "in_review" });
    let admit = false;
    const wakeup = vi.fn(async (id: string, input: Parameters<Parameters<typeof delegatedDecisionDelivery>[1]["wakeup"]>[1] = {}) => {
      if (!admit) return null as never; // the wake was dropped: no receipt
      const [wake] = await db.insert(agentWakeupRequests).values({ companyId, agentId: id, source: "automation",
        idempotencyKey: String(input.idempotencyKey), payload: input.payload as Record<string, unknown> }).returning();
      return wake as never;
    });
    const delivery = delegatedDecisionDelivery(db, { wakeup });
    const load = async () => (await db.select().from(issueThreadInteractions).where(eq(issueThreadInteractions.id, request.id)))[0]!;
    await delivery.sweep();
    const failed = await load();
    expect(failed.delegation).toMatchObject({ deliveryError: "delegate_wake_not_admitted", deliveryAttempts: 1 });
    const retryAt = Date.parse(failed.delegation!.deliveryRetryAt!);
    expect(retryAt - Date.now()).toBeGreaterThan(20_000);
    expect(retryAt - Date.now()).toBeLessThanOrEqual(30_000);
    // Other companies' rows may be due sooner; this row is never due later than its retry time.
    expect(await delivery.nextDue()).toBeLessThanOrEqual(retryAt);
    const mine = () => wakeup.mock.calls.filter(call => (call[1]?.payload as { delegatedRequest?: { requestId?: string } })?.delegatedRequest?.requestId === request.id);
    await delivery.sweep(); // not due yet
    expect(mine()).toHaveLength(1);
    await db.update(issueThreadInteractions).set({ delegation: { ...failed.delegation!, deliveryRetryAt: new Date(0).toISOString() } })
      .where(eq(issueThreadInteractions.id, request.id));
    admit = true;
    await delivery.sweep();
    expect(mine()).toHaveLength(2);
    expect(mine()[1]?.[1]?.idempotencyKey).toMatch(/:retry-1$/);
    const delivered = await load();
    expect(delivered.delegation?.notifiedRevision).toBe(delivered.delegation?.revision);
    expect(delivered.delegation).not.toHaveProperty("deliveryError");
    expect(delivered.delegation).not.toHaveProperty("deliveryAttempts");
    expect(delivered.delegation).not.toHaveProperty("deliveryRetryAt");
    await delivery.sweep();
    expect(mine()).toHaveLength(2);
  });
  it("redelivers a legacy permanent failure once but keeps a changed delegation stopped", async () => {
    const mainId = await addLeadMain();
    await activate();
    const legacy = await question(workerId), changed = await question(workerId);
    await db.insert(issues).values({ id: randomUUID(), companyId, projectId, title: "Main conversation", conversationAgentId: mainId,
      conversationUserId: ownerId, assigneeAgentId: mainId, conversationState: "waiting", status: "in_review" });
    for (const [row, code] of [[legacy, "delegate_wake_not_admitted"], [changed, "delegation_changed"]] as const)
      await db.update(issueThreadInteractions).set({ delegation: { ...row.delegation!, deliveryError: code } })
        .where(eq(issueThreadInteractions.id, row.id));
    const wakeup = vi.fn(async (id: string, input: Parameters<Parameters<typeof delegatedDecisionDelivery>[1]["wakeup"]>[1] = {}) => {
      const [wake] = await db.insert(agentWakeupRequests).values({ companyId, agentId: id, source: "automation",
        idempotencyKey: String(input.idempotencyKey), payload: input.payload as Record<string, unknown> }).returning();
      return wake as never;
    });
    await delegatedDecisionDelivery(db, { wakeup }).sweep();
    const requested = wakeup.mock.calls.map(call => (call[1]?.payload as { delegatedRequest?: { requestId?: string } })?.delegatedRequest?.requestId);
    expect(requested).toContain(legacy.id);
    expect(requested).not.toContain(changed.id);
  });
  it.each(["interaction", "approval", "hidden", "generation", "owner"] as const)("routes a delegated decision through its task handoff (%s)", async mode => {
    const mainId = await addLeadMain();
    await activate();
    const request = await question(workerId), originalId = randomUUID(), handoffId = randomUUID();
    await db.insert(issues).values([
      { id: originalId, companyId, projectId, title: "Chat 1", conversationState: "active", conversationAgentId: mainId,
        conversationUserId: ownerId, assigneeAgentId: mainId, createdAt: new Date(0) },
      { id: handoffId, companyId, projectId, title: "Chat 2", conversationSlot: 2, conversationState: "active", conversationAgentId: mainId,
        conversationUserId: mode === "owner" ? "another-owner" : ownerId, assigneeAgentId: mainId,
        hiddenAt: mode === "hidden" ? new Date() : null, conversationSessionGeneration: 2 },
    ]);
    await db.insert(chatTaskHandoffs).values({ companyId, taskId: issueId, conversationId: handoffId, agentId: mainId,
      sessionGeneration: mode === "generation" ? 1 : 2 });
    let requestId = request.id;
    if (mode === "approval") {
      await db.update(issueThreadInteractions).set({ status: "cancelled" }).where(eq(issueThreadInteractions.id, request.id));
      const [approval] = await db.insert(approvals).values({ companyId, type: "request_board_approval", requestedByAgentId: workerId,
        payload: {}, delegation: request.delegation }).returning();
      requestId = approval.id;
      await db.insert(issueApprovals).values({ companyId, issueId, approvalId: requestId });
    }
    const wakeup = vi.fn(async (id: string, input: Parameters<Parameters<typeof delegatedDecisionDelivery>[1]["wakeup"]>[1] = {}) => {
      const [wake] = await db.insert(agentWakeupRequests).values({ companyId, agentId: id, source: "automation",
        idempotencyKey: String(input.idempotencyKey), payload: input.payload as Record<string, unknown> }).returning();
      return wake as never;
    });
    await delegatedDecisionDelivery(db, { wakeup }).sweep();
    expect(wakeup).toHaveBeenCalledWith(mainId, expect.objectContaining({ payload: expect.objectContaining({
      issueId: ["interaction", "approval"].includes(mode) ? handoffId : originalId,
      delegatedRequest: expect.objectContaining({ requestId }),
    }) }));
  });
  it.each([false, true])("delivers approval source context only when linked=%s", async linked => {
    const card = await delegatedFixture("approval"), conversationId = randomUUID();
    await db.update(issues).set({ identifier: `D${companyId.slice(0, 6)}-963` }).where(eq(issues.id, issueId));
    if (linked) await db.insert(issueApprovals).values({ companyId, issueId, approvalId: card.id });
    await db.insert(issues).values({ id: conversationId, companyId, title: "Delegate conversation", conversationAgentId: momoId,
      conversationUserId: ownerId, assigneeAgentId: momoId, conversationState: "active" });
    const wakeup = vi.fn(async (id: string, input: Parameters<Parameters<typeof delegatedDecisionDelivery>[1]["wakeup"]>[1] = {}) => {
      const [wake] = await db.insert(agentWakeupRequests).values({ companyId, agentId: id, source: "automation",
        idempotencyKey: String(input.idempotencyKey), payload: input.payload as Record<string, unknown> }).returning();
      return wake as never;
    });
    const delivery = delegatedDecisionDelivery(db, { wakeup });
    await delivery.sweep(); await delivery.sweep();
    expect(wakeup).toHaveBeenCalledTimes(1);
    for (const value of [wakeup.mock.calls[0]?.[1]?.payload, wakeup.mock.calls[0]?.[1]?.contextSnapshot]) {
      const delegated = (value as { delegatedRequest: Record<string, unknown> }).delegatedRequest;
      expect(delegated).toMatchObject({ kind: "approval", requestId: card.id, revision: card.delegation!.revision,
        replyTemplates: [expect.objectContaining({ path: `/api/approvals/${card.id}/approve`, reasonField: "decisionNote" }),
          expect.objectContaining({ path: `/api/approvals/${card.id}/reject`, reasonField: "decisionNote" })] });
      if (linked) expect(delegated.sourceIssues).toEqual([{ id: issueId, identifier: `D${companyId.slice(0, 6)}-963` }]);
      else expect(delegated).not.toHaveProperty("sourceIssues");
    }
    const detail = (await http().get(`${delegatedPath}/approval/${card.id}`).expect(200)).body;
    expect(detail.sources.map((source: { id: string }) => source.id)).toEqual(linked ? [issueId] : []);
  });
  it("delivers a worker decision once to the lead main's conversation", async () => {
    const mainId = await addLeadMain();
    await activate();
    const request = await question(workerId), conversationId = randomUUID();
    await db.update(issues).set({ identifier: `D${companyId.slice(0, 6)}-963` }).where(eq(issues.id, issueId));
    expect(request.delegation).toMatchObject({ level: "pm", recipientAgentId: mainId });
    await db.insert(issues).values({ id: conversationId, companyId, projectId, title: "Main conversation", conversationAgentId: mainId,
      conversationUserId: ownerId, assigneeAgentId: mainId, conversationState: "active" });
    const wakeup = vi.fn(async (id: string, input: Parameters<Parameters<typeof delegatedDecisionDelivery>[1]["wakeup"]>[1] = {}) => {
      const [wake] = await db.insert(agentWakeupRequests).values({ companyId, agentId: id, source: "automation",
        idempotencyKey: String(input.idempotencyKey), payload: input.payload as Record<string, unknown> }).returning();
      return wake as never;
    });
    const delivery = delegatedDecisionDelivery(db, { wakeup });
    await delivery.sweep(); await delivery.sweep();
    expect(wakeup).toHaveBeenCalledTimes(1);
    expect(wakeup.mock.calls[0]?.[0]).toBe(mainId);
    expect(wakeup.mock.calls[0]?.[1]?.payload).toMatchObject({ issueId: conversationId, delegatedRequest: { requestId: request.id } });
    for (const value of [wakeup.mock.calls[0]?.[1]?.payload, wakeup.mock.calls[0]?.[1]?.contextSnapshot])
      expect(value).toMatchObject({ delegatedRequest: { kind: "interaction", requestId: request.id,
        revision: request.delegation!.revision, sourceIssues: [{ id: issueId, identifier: `D${companyId.slice(0, 6)}-963` }] } });
    expect(wakeup.mock.calls[0]?.[1]?.contextSnapshot?.message).toContain("summaryMarkdown");
  });
});
