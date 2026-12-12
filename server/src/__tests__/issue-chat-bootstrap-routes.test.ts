import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  activityLog, agents, assets, heartbeatRuns, heartbeatRunWatchdogDecisions, issueAccessGrants, issueAttachments, issueComments, issueRecoveryActions, issues, issueThreadInteractions, nativeRunFinalizations,
} from "@paperclipai/db";
import { issueRoutes } from "../routes/issues.js";
import { activityRoutes } from "../routes/activity.js";
import { agentRoutes } from "../routes/agents.js";
import { errorHandler } from "../middleware/index.js";
import { recordAntigravitySwarmRequest } from "../services/antigravity-swarm.js";
import { describeEmbeddedPostgres, seedCompanyWithBoardAccess, useEmbeddedPostgres, type BoardActor } from "./helpers/route-test-harness.js";
import { createStatementCensus, formatStatementCensus } from "./helpers/statement-census.js";

describeEmbeddedPostgres("task chat bootstrap", () => {
  const ctx = useEmbeddedPostgres("paperclip-issue-chat-bootstrap-");
  const oldPrivacy = process.env.PAPERCLIP_ISSUE_PRIVACY_MODE;
  beforeAll(() => { process.env.PAPERCLIP_ISSUE_PRIVACY_MODE = "enforce"; });
  afterAll(() => {
    if (oldPrivacy === undefined) delete process.env.PAPERCLIP_ISSUE_PRIVACY_MODE;
    else process.env.PAPERCLIP_ISSUE_PRIVACY_MODE = oldPrivacy;
  });
  // Run decorations (output silence) are relative to now; hold the clock so the
  // single endpoints and the bootstrap see the same instant.
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-09T12:00:00.000Z") }); });
  afterEach(() => { vi.useRealTimers(); });

  function app(actor: BoardActor | Express.Request["actor"]) {
    const result = express();
    result.use(express.json());
    result.use((req, _res, next) => { req.actor = actor as Express.Request["actor"]; next(); });
    result.use("/api", issueRoutes(ctx.db, {} as never));
    result.use("/api", activityRoutes(ctx.db));
    result.use("/api", agentRoutes(ctx.db));
    result.use(errorHandler);
    return result;
  }
  const url = (companyId: string) => `/api/companies/${companyId}/issues/chat-bootstrap`;

  let issueCounter = 0;
  /** A task with comments, their input facts, other activity, a running run, an interaction and an attachment. */
  async function seedTask(companyId: string, options: { conversation?: boolean; description?: string | null; userId: string }) {
    const [agent] = await ctx.db.insert(agents).values({ companyId, name: `Agent ${randomUUID().slice(0, 6)}`, role: "engineer", adapterType: "process" }).returning();
    const issueId = randomUUID();
    const runId = randomUUID();
    const number = ++issueCounter;
    const [company] = await ctx.db.execute<{ issue_prefix: string }>(
      `select issue_prefix from companies where id = '${companyId}'` as never,
    ) as unknown as Array<{ issue_prefix: string }>;
    const identifier = `${company!.issue_prefix}-${number}`;
    await ctx.db.insert(issues).values({
      id: issueId, companyId, identifier, issueNumber: number, title: `Task ${number}`,
      description: options.description === undefined ? "Do the thing" : options.description,
      status: "in_progress", assigneeAgentId: agent!.id,
      ...(options.conversation ? { conversationAgentId: agent!.id, conversationUserId: options.userId, conversationState: "waiting" } : {}),
    });
    await ctx.db.insert(heartbeatRuns).values({
      id: runId, companyId, agentId: agent!.id, issueId, status: "running", runtimeMode: "native",
      contextSnapshot: { issueId }, startedAt: new Date("2026-11-09T11:59:00.000Z"),
    });
    await ctx.db.update(issues).set({ executionRunId: runId }).where(eq(issues.id, issueId));
    const comments = Array.from({ length: 7 }, (_, i) => ({
      id: randomUUID(), companyId, issueId,
      ...(i % 3 === 0
        ? { authorType: "user" as const, authorUserId: options.userId }
        : { authorType: "agent" as const, authorAgentId: agent!.id, createdByRunId: runId }),
      body: `Message ${i}`, createdAt: new Date(Date.UTC(2026, 10, 9, 10, i)),
    }));
    await ctx.db.insert(issueComments).values(comments);
    await ctx.db.insert(activityLog).values([
      ...comments.map((comment) => ({
        companyId, actorType: "user", actorId: options.userId, action: "issue.comment_added",
        entityType: "issue", entityId: issueId, details: { commentId: comment.id, currentReferencedIssues: [{ id: "ref-current" }], addedReferencedIssues: [{ id: "ref-added" }], removedReferencedIssues: [{ id: "ref-removed" }] }, createdAt: comment.createdAt,
      })),
      { companyId, actorType: "user", actorId: options.userId, action: "issue.updated", entityType: "issue", entityId: issueId, details: { status: "in_progress" } },
    ]);
    await ctx.db.insert(issueThreadInteractions).values({
      companyId, issueId, kind: "ask_user_questions", status: "pending", effectiveResolverPolicy: "human_only",
      sourceRunId: runId,
      payload: { version: 1, questions: [{ id: "q1", prompt: "Ship it?", selectionMode: "single", options: [{ id: "yes", label: "Yes" }] }] },
    });
    const [asset] = await ctx.db.insert(assets).values({
      companyId, provider: "local_disk", objectKey: `assets/${randomUUID()}`, contentType: "text/plain", byteSize: 5, sha256: "abc", originalFilename: "notes.txt",
    }).returning();
    await ctx.db.insert(issueAttachments).values({ companyId, issueId, assetId: asset!.id, issueCommentId: comments[0]!.id });
    return { issueId, identifier, runId, agentId: agent!.id, commentIds: comments.map((comment) => comment.id) };
  }

  /** The payloads the chat reads today, one request each. */
  async function singleEndpoints(server: express.Express, ref: string) {
    const get = async (path: string) => {
      const res = await request(server).get(path);
      expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(200);
      return res.body;
    };
    const recentComments = await get(`/api/issues/${ref}/recent-comments`);
    const commentIds = (recentComments.comments as Array<{ id: string }>).map((comment) => comment.id).sort();
    return {
      issue: await get(`/api/issues/${ref}?view=core`),
      recentComments,
      commentInputFacts: await get(`/api/issues/${ref}/activity?view=comment-inputs&commentIds=${commentIds.join(",")}`),
      recentActivity: await get(`/api/issues/${ref}/activity?view=recent`),
      recentRuns: await get(`/api/issues/${ref}/runs?view=recent`),
      interactions: await get(`/api/issues/${ref}/interactions`),
      attachments: await get(`/api/issues/${ref}/attachments`),
      liveRuns: await get(`/api/issues/${ref}/live-runs`),
      activeRun: await get(`/api/issues/${ref}/active-run`),
    };
  }

  it("serves each field exactly as its single endpoint does, for an ordinary task and a conversation", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Bootstrap");
    const ordinary = await seedTask(f.companyId, { userId: f.userId, description: null });
    const conversation = await seedTask(f.companyId, { userId: f.userId, conversation: true });
    const server = app(f.actor);

    const res = await request(server).get(url(f.companyId)).query({ ids: `${ordinary.issueId},${conversation.issueId}` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.body.items.map((item: { ref: string }) => item.ref)).toEqual([ordinary.issueId, conversation.issueId]);

    for (const [index, task] of [ordinary, conversation].entries()) {
      const item = res.body.items[index];
      const expected = await singleEndpoints(server, task.issueId);
      expect(Object.keys(item).sort()).toEqual(["ref", ...Object.keys(expected)].sort());
      for (const [field, value] of Object.entries(expected)) expect(item[field], field).toEqual(value);
      for (const activity of [...item.recentActivity, ...item.commentInputFacts].filter(row => row.action === "issue.comment_added")) {
        expect(activity.details).not.toHaveProperty("currentReferencedIssues");
        expect(activity.details.addedReferencedIssues).toEqual([{ id: "ref-added" }]);
        expect(activity.details.removedReferencedIssues).toEqual([{ id: "ref-removed" }]);
      }
      const fullActivity = await request(server).get(`/api/issues/${task.issueId}/activity`);
      expect(fullActivity.body.find((row: { action: string; details: Record<string, unknown> }) => row.action === "issue.comment_added").details.currentReferencedIssues).toEqual([{ id: "ref-current" }]);
      const singleBootstrap = await request(server).get(`/api/issues/${task.issueId}/chat-bootstrap`);
      expect(singleBootstrap.status).toBe(200);
      expect(singleBootstrap.body.recentActivity).toEqual(item.recentActivity);
      expect(singleBootstrap.body.commentInputFacts).toEqual(item.commentInputFacts);
      // The fixture exercises every field, so equality is not vacuous.
      expect(item.recentComments.comments.length).toBeGreaterThan(0);
      expect(item.commentInputFacts.length).toBe(item.recentComments.comments.length);
      expect(item.recentActivity.length).toBeGreaterThan(item.commentInputFacts.length);
      expect(item.recentRuns.map((run: { runId: string }) => run.runId)).toEqual([task.runId]);
      expect(item.interactions).toHaveLength(1);
      expect(item.attachments).toEqual([expect.objectContaining({ contentPath: expect.stringMatching(/^\/api\/attachments\//) })]);
      expect(item.liveRuns.map((run: { id: string }) => run.id)).toEqual([task.runId]);
      expect(item.activeRun).toMatchObject({ id: task.runId, agentId: task.agentId });
    }
    // The two branches of recent comments differ: a conversation keeps a contiguous window.
    expect(res.body.items[1].recentComments.comments).toHaveLength(7);
    expect(res.body.items[1].recentComments.oldestCommentId).toBeDefined();
    expect(res.body.items[0].recentComments).not.toHaveProperty("oldestCommentId");
  });

  it("marks a recorded /swarm request on every path that returns comments to the thread", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Swarm marker");
    const server = app(f.actor);
    for (const conversation of [false, true]) {
      const task = await seedTask(f.companyId, { userId: f.userId, conversation });
      const requested = task.commentIds[6]!;
      await recordAntigravitySwarmRequest(ctx.db, { companyId: f.companyId, issueId: task.issueId, commentId: requested, userId: f.userId });
      const marks = (comments: Array<{ id: string; nativeCommand?: string }>) =>
        comments.filter((comment) => comment.nativeCommand === "swarm").map((comment) => comment.id);

      const list = await request(server).get(`/api/issues/${task.issueId}/comments`).expect(200);
      expect(marks(list.body), "comments").toEqual([requested]);
      const one = await request(server).get(`/api/issues/${task.issueId}/comments/${requested}`).expect(200);
      expect(one.body.nativeCommand, "comment").toBe("swarm");
      const recent = await request(server).get(`/api/issues/${task.issueId}/recent-comments`).expect(200);
      expect(marks(recent.body.comments), "recent-comments").toEqual([requested]);
      const single = await request(server).get(`/api/issues/${task.issueId}/chat-bootstrap`).expect(200);
      expect(marks(single.body.recentComments.comments), "chat-bootstrap").toEqual([requested]);
      const batch = await request(server).get(url(f.companyId)).query({ ids: task.issueId }).expect(200);
      expect(marks(batch.body.items[0].recentComments.comments), "batch chat-bootstrap").toEqual([requested]);
    }
  });

  it("measures bootstrap fan-out for five live chats with comments and interactions", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Fanout");
    const tasks: Array<Awaited<ReturnType<typeof seedTask>>> = [];
    for (let index = 0; index < 5; index++) tasks.push(await seedTask(f.companyId, { userId: f.userId, conversation: true }));
    const server = app(f.actor);
    const census = createStatementCensus(ctx.db);
    try {
      for (const count of [1, 5]) {
        let response: request.Response | undefined;
        const measured = await census.measure(async () => {
          response = await request(server).get(url(f.companyId)).query({ ids: tasks.slice(0, count).map(task => task.issueId).join(",") }).expect(200);
        }, { stacks: true });
        expect(response!.body.items).toHaveLength(count);
        expect(measured.statements, formatStatementCensus(`live bootstrap ${count}`, measured)).toBeLessThanOrEqual(count === 1 ? 39 : 173);
        if (process.env.PAPERCLIP_QUERY_CENSUS_DIR) {
          writeFileSync(join(process.env.PAPERCLIP_QUERY_CENSUS_DIR, `bootstrap-live-${count}.json`), JSON.stringify({ measured, body: response!.body }, null, 2));
        }
      }
    } finally {
      census.uninstall();
    }
  });

  it("follows request order with mixed UUIDs and identifiers, and reads a task named twice once per ref", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Order");
    const a = await seedTask(f.companyId, { userId: f.userId });
    const b = await seedTask(f.companyId, { userId: f.userId });
    const ids = [b.identifier.toLowerCase(), a.issueId.toUpperCase(), b.issueId, ` ${b.identifier} `];
    const res = await request(app(f.actor)).get(url(f.companyId)).query({ ids: ids.join(",") }).expect(200);
    // Normalized and deduplicated by the contract; the same task under two refs is returned for each ref.
    expect(res.body.items.map((item: { ref: string; issue: { id: string } }) => [item.ref, item.issue.id])).toEqual([
      [b.identifier, b.issueId], [a.issueId, a.issueId], [b.issueId, b.issueId],
    ]);
    expect(res.body.items[0].issue).toEqual(res.body.items[2].issue);
  });

  it("omits foreign, private, missing and unknown tasks and never discloses their data", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Visible");
    const foreign = await seedCompanyWithBoardAccess(ctx.db, "Foreign");
    const visible = await seedTask(f.companyId, { userId: f.userId });
    const foreignTask = await seedTask(foreign.companyId, { userId: foreign.userId });
    const privateTask = await seedTask(f.companyId, { userId: "someone-else" });
    await ctx.db.update(issues).set({
      visibility: "private", privacyRootIssueId: privateTask.issueId, responsibleUserId: "someone-else", createdByUserId: "someone-else",
    }).where(eq(issues.id, privateTask.issueId));

    const ids = [privateTask.issueId, foreignTask.issueId, foreignTask.identifier, visible.issueId, randomUUID(), "NOPE-999"];
    const res = await request(app(f.actor)).get(url(f.companyId)).query({ ids: ids.join(",") }).expect(200);
    expect(res.body.items.map((item: { ref: string }) => item.ref)).toEqual([visible.issueId]);
    const body = JSON.stringify(res.body);
    for (const hidden of [privateTask, foreignTask]) {
      expect(body).not.toContain(hidden.issueId);
      expect(body).not.toContain(hidden.runId);
      for (const commentId of hidden.commentIds) expect(body).not.toContain(commentId);
    }
    // A private task is denied by the read policy on its single endpoint too.
    await request(app(f.actor)).get(`/api/issues/${privateTask.issueId}/recent-comments`).expect(404);
    // Another company's bootstrap is out of reach.
    await request(app(f.actor)).get(url(foreign.companyId)).query({ ids: foreignTask.issueId }).expect(403);
  });

  it("serves one task by UUID or identifier as exactly the batch item, never as a 304", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Single");
    const ordinary = await seedTask(f.companyId, { userId: f.userId });
    const conversation = await seedTask(f.companyId, { userId: f.userId, conversation: true });
    const server = app(f.actor);
    for (const task of [ordinary, conversation]) {
      const batch = await request(server).get(url(f.companyId)).query({ ids: `${task.issueId},${task.identifier}` }).expect(200);
      const byUuid = await request(server).get(`/api/issues/${task.issueId.toUpperCase()}/chat-bootstrap`).expect(200);
      expect(byUuid.headers["cache-control"]).toBe("private, no-store");
      // Not the issue-detail ETag middleware (which would set `must-revalidate`); a fetch without validators is a 200.
      expect(byUuid.body).toEqual(batch.body.items[0]);
      expect(byUuid.body.ref).toBe(task.issueId);
      const byIdentifier = await request(server).get(`/api/issues/${task.identifier.toLowerCase()}/chat-bootstrap`).expect(200);
      expect(byIdentifier.body).toEqual(batch.body.items[1]);
      expect(byIdentifier.body.ref).toBe(task.identifier);
      // And each field is the single endpoint's payload.
      const expected = await singleEndpoints(server, task.issueId);
      for (const [field, value] of Object.entries(expected)) expect(byUuid.body[field], field).toEqual(value);
    }
  });

  it("returns 404 for a missing, private or other-company task through the single-task route", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Single404");
    const foreign = await seedCompanyWithBoardAccess(ctx.db, "Single404 foreign");
    const foreignTask = await seedTask(foreign.companyId, { userId: foreign.userId });
    const privateTask = await seedTask(f.companyId, { userId: "someone-else" });
    await ctx.db.update(issues).set({
      visibility: "private", privacyRootIssueId: privateTask.issueId, responsibleUserId: "someone-else", createdByUserId: "someone-else",
    }).where(eq(issues.id, privateTask.issueId));
    const server = app(f.actor);
    for (const ref of [privateTask.issueId, privateTask.identifier, foreignTask.issueId, foreignTask.identifier, randomUUID(), "NOPE-999", "not a ref"]) {
      const res = await request(server).get(`/api/issues/${encodeURIComponent(ref)}/chat-bootstrap`);
      expect(res.status, ref).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain("Task ");
    }
  });

  it.each([
    "", "?ids=", "?ids=,", "?ids=nope", "?ids=not-a-uuid-or-identifier!", "?ids[]=x", "?ids[x]=x",
    `?ids=${randomUUID()}&extra=1`, `?ids=${randomUUID()}&ids=${randomUUID()}`,
    `?ids=${Array.from({ length: 11 }, () => randomUUID()).join(",")}`,
  ])("rejects invalid query %s", async (query) => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Invalid");
    await request(app(f.actor)).get(url(f.companyId) + query).expect(400);
  });

  it("rejects task-bridge keys and serves ordinary same-company agents", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Bridge");
    const task = await seedTask(f.companyId, { userId: f.userId });
    const actor: Express.Request["actor"] = { type: "agent", agentId: task.agentId, companyId: f.companyId, source: "agent_key" };
    const res = await request(app(actor)).get(url(f.companyId)).query({ ids: task.issueId }).expect(200);
    expect(res.body.items).toHaveLength(1);
    await request(app({ ...actor, keyScope: { kind: "task_bridge", issueId: task.issueId } } as Express.Request["actor"]))
      .get(url(f.companyId)).query({ ids: task.issueId }).expect(403);
  });

  it.each([1, 5, 10])("batches shared run facts and preserves all payloads for %i tasks", async (count) => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Cost");
    const tasks: Array<Awaited<ReturnType<typeof seedTask>>> = [];
    for (let i = 0; i < count; i++) tasks.push(await seedTask(f.companyId, { userId: f.userId, conversation: i % 2 === 0 }));
    const server = app(f.actor);
    // Individual endpoints remain the independent reference implementation.
    const expected = [];
    for (const task of tasks) expected.push({ ref: task.issueId, ...await singleEndpoints(server, task.issueId) });
    const census = createStatementCensus(ctx.db);
    try {
      let body: unknown;
      const measured = await census.measure(async () => {
        const res = await request(server).get(url(f.companyId)).query({ ids: tasks.map((task, i) => i % 2 ? task.identifier : task.issueId).join(",") }).expect(200);
        body = res.body;
      });
      const normalized = JSON.parse(JSON.stringify(expected));
      for (let i = 0; i < count; i++) normalized[i].ref = i % 2 ? tasks[i]!.identifier : tasks[i]!.issueId;
      expect(body).toEqual({ items: normalized });
      if (process.env.PAPERCLIP_QUERY_CENSUS_DIR) {
        writeFileSync(join(process.env.PAPERCLIP_QUERY_CENSUS_DIR, `bootstrap-equivalence-${count}.json`), JSON.stringify({ statements: measured.statements, actual: body, expected: { items: normalized } }, null, 2));
      }
      process.stdout.write(`${JSON.stringify({ chatBootstrap: { tasks: count, statements: measured.statements } })}\n`);
      if (process.env.CHAT_BOOTSTRAP_DUMP) process.stdout.write(formatStatementCensus("bootstrap", measured, 60) + "\n");
      expect(measured.log.some(({ sql }) => /^\s*(insert|update|delete)\b/i.test(sql))).toBe(false);
      expect(measured.log.some(({ sql }) => /\bcost_events\b/i.test(sql))).toBe(false);
      expect(measured.statements, formatStatementCensus("bootstrap", measured, 10)).toBeLessThanOrEqual(16 + 21 * count);
      for (const table of ["native_run_finalizations", "issue_recovery_actions", "heartbeat_run_watchdog_decisions", "issue_watchdogs"]) {
        const reads = measured.log.filter(({ sql }) => sql.includes(`from "${table}"`));
        expect(reads.length, table).toBe(1);
      }
    } finally {
      census.uninstall();
    }
  }, 60_000);

  it.each([1, 5, 10])("keeps mixed-run payloads equivalent after grant revocation and foreign refs (%i tasks)", async (count) => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Mixed");
    const foreign = await seedCompanyWithBoardAccess(ctx.db, "Foreign mixed");
    const foreignTask = await seedTask(foreign.companyId, { userId: foreign.userId });
    const tasks: Array<Awaited<ReturnType<typeof seedTask>>> = [];
    for (let i = 0; i < count; i++) {
      const task = await seedTask(f.companyId, { userId: "another-person", conversation: i % 2 === 1 });
      tasks.push(task);
      const status = (["running", "queued", "succeeded"] as const)[i % 3]!;
      await ctx.db.update(heartbeatRuns).set({
        nativeIssueId: task.issueId, status,
        // The reference /runs endpoint may backfill terminal rows; freeze that unrelated state.
        livenessState: status === "succeeded" ? "completed" : null,
        startedAt: status === "queued" ? null : new Date("2026-11-09T11:59:00.000Z"),
        finishedAt: status === "succeeded" ? new Date("2026-11-09T11:59:30.000Z") : null,
      }).where(eq(heartbeatRuns.id, task.runId));
      await ctx.db.insert(nativeRunFinalizations).values({ companyId: f.companyId, issueId: task.issueId, runId: task.runId, phase: "observed" });
      await ctx.db.insert(heartbeatRunWatchdogDecisions).values({
        companyId: f.companyId, runId: task.runId, decision: "snooze", snoozedUntil: new Date("2026-11-09T12:10:00.000Z"),
      });
    }
    const first = tasks[0]!;
    await ctx.db.insert(issueRecoveryActions).values({
      companyId: f.companyId, sourceIssueId: first.issueId, kind: "execution", cause: "workspace_restore_failed",
      fingerprint: randomUUID(), nextAction: "Inspect saved files", status: "active", evidence: { runId: first.runId },
    });
    await ctx.db.update(issues).set({ visibility: "private", privacyRootIssueId: first.issueId,
      responsibleUserId: "another-person", createdByUserId: "another-person" }).where(eq(issues.id, first.issueId));
    const [grant] = await ctx.db.insert(issueAccessGrants).values({ issueId: first.issueId, subjectType: "user", subjectId: f.userId, source: "explicit" }).returning();
    const server = app(f.actor);
    const readAndCompare = async (readable: typeof tasks) => {
      const expected = [];
      for (const task of readable) expected.push({ ref: task.identifier, ...await singleEndpoints(server, task.issueId) });
      const refs = tasks.map(task => task.identifier);
      // Keep the request at the ten-ref limit. Foreign aliases replace a now-hidden ref below.
      const response = await request(server).get(url(f.companyId)).query({ ids: refs.join(",") }).expect(200);
      expect(response.body).toEqual({ items: JSON.parse(JSON.stringify(expected)) });
      return response.body;
    };
    const before = await readAndCompare(tasks);
    expect(before.items[0].recentRuns[0].execution.phase).toBe("recovery_needed");
    expect(before.items[0].liveRuns[0].outputSilence.level).toBe("snoozed");
    await ctx.db.update(issueAccessGrants).set({ revokedAt: new Date() }).where(eq(issueAccessGrants.id, grant!.id));
    await readAndCompare(tasks.slice(1));
    await request(server).get(`/api/issues/${first.issueId}/chat-bootstrap`).expect(404);
    const refs = [foreignTask.identifier, ...tasks.slice(1).map(task => task.identifier)];
    const scoped = await request(server).get(url(f.companyId)).query({ ids: refs.join(",") }).expect(200);
    const expected = [];
    for (const task of tasks.slice(1)) expected.push({ ref: task.identifier, ...await singleEndpoints(server, task.issueId) });
    expect(scoped.body).toEqual({ items: JSON.parse(JSON.stringify(expected)) });
    expect(JSON.stringify(scoped.body)).not.toContain(foreignTask.runId);
  }, 60_000);

  it("preserves queue lines for ten full agents across projection read groups", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Full queues");
    const tasks: Array<Awaited<ReturnType<typeof seedTask>>> = [];
    for (let i = 0; i < 10; i++) {
      const task = await seedTask(f.companyId, { userId: f.userId });
      tasks.push(task);
      await ctx.db.update(agents).set({ runtimeConfig: { heartbeat: { maxConcurrentRuns: 1 } } }).where(eq(agents.id, task.agentId));
      await ctx.db.update(heartbeatRuns).set({ status: "queued", startedAt: null }).where(eq(heartbeatRuns.id, task.runId));
      await ctx.db.insert(heartbeatRuns).values({ companyId: f.companyId, agentId: task.agentId, scopeKind: "company", status: "running", startedAt: new Date("2026-11-09T11:58:00.000Z") });
    }
    const server = app(f.actor);
    const refs = tasks.map(task => task.issueId).join(",");
    const expected = [];
    for (const task of tasks) expected.push({ ref: task.issueId, ...await singleEndpoints(server, task.issueId) });
    for (const item of expected) expect(item.activeRun.execution.agentQueue).toMatchObject({ position: 1, runningCount: 1 });
    const after = await request(server).get(url(f.companyId)).query({ ids: refs }).expect(200);
    expect(after.body).toEqual({ items: JSON.parse(JSON.stringify(expected)) });
  }, 60_000);

  it("does not start the run liveness backfill for finished runs", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "Backfill");
    const task = await seedTask(f.companyId, { userId: f.userId });
    const [run] = await ctx.db.select({ agentId: heartbeatRuns.agentId }).from(heartbeatRuns).where(eq(heartbeatRuns.issueId, task.issueId));
    // A finished run without a liveness state is what `/runs` backfills in the background.
    const finishedRunId = randomUUID();
    await ctx.db.insert(heartbeatRuns).values({
      id: finishedRunId, companyId: f.companyId, agentId: run!.agentId, issueId: task.issueId, status: "succeeded", runtimeMode: "native",
      contextSnapshot: { issueId: task.issueId }, startedAt: new Date("2026-11-09T11:00:00.000Z"), finishedAt: new Date("2026-11-09T11:05:00.000Z"),
    });
    const server = app(f.actor);

    expect((await request(server).get(url(f.companyId)).query({ ids: task.issueId })).status).toBe(200);
    expect((await request(server).get(`/api/issues/${task.issueId}/chat-bootstrap`)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const [after] = await ctx.db.select({ livenessState: heartbeatRuns.livenessState }).from(heartbeatRuns).where(eq(heartbeatRuns.id, finishedRunId));
    expect(after!.livenessState).toBeNull();

    // Control: the task page's own runs read still schedules it.
    expect((await request(server).get(`/api/issues/${task.issueId}/runs`).query({ view: "recent" })).status).toBe(200);
    await expect.poll(async () => {
      const [row] = await ctx.db.select({ livenessState: heartbeatRuns.livenessState }).from(heartbeatRuns).where(eq(heartbeatRuns.id, finishedRunId));
      return row!.livenessState;
    }, { timeout: 5_000 }).not.toBeNull();
  });

  it("resolves identifier-based GET /issues/:identifier once without re-reading issues", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "IdentifierMemo");
    const task = await seedTask(f.companyId, { userId: f.userId });
    const server = app(f.actor);

    const byUuid = await request(server).get(`/api/issues/${task.issueId}`).expect(200);

    const statements: string[] = [];
    const client = ctx.db.$client as unknown as { options: { debug?: unknown } };
    const previousDebug = client.options.debug;
    client.options.debug = (_connection: number, query: string) => { statements.push(query); };
    let byIdentifier;
    try {
      byIdentifier = await request(server).get(`/api/issues/${task.identifier}`).expect(200);
    } finally {
      client.options.debug = previousDebug;
    }

    expect(byIdentifier.body).toEqual(byUuid.body);
    // `router.param("id")` seeds the per-request issue memo under the resolved
    // UUID, so the route handler does not query `issues` by id a second time.
    const primaryIssueLookups = statements.filter((statement) =>
      /^select\s+"id",\s+"company_id",\s+"conversation_agent_id"/i.test(statement.trim()) &&
      /from\s+"issues"\s+where\s+"issues"\."(id|identifier)"\s*=/i.test(statement),
    );
    expect(primaryIssueLookups).toHaveLength(1);
    expect(primaryIssueLookups[0]).toMatch(/"issues"\."identifier"\s*=/i);
  });

  it("returns exact bounded recent-comment slices for ordinary and conversation tasks", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "RecentWindowOracle");
    const server = app(f.actor);
    const [agent] = await ctx.db
      .insert(agents)
      .values({ companyId: f.companyId, name: "Oracle Agent", role: "engineer", adapterType: "process" })
      .returning();

    // Ordinary task with empty description: should return first human instruction,
    // latest human comment, and 4 newest comments deduplicated, with hasMore = true.
    const ordinaryId = randomUUID();
    await ctx.db.insert(issues).values({
      id: ordinaryId,
      companyId: f.companyId,
      issueNumber: 901,
      identifier: "ORA-901",
      title: "Ordinary oracle",
      description: null,
      status: "in_progress",
      assigneeAgentId: agent!.id,
      responsibleUserId: f.userId,
      createdByUserId: f.userId,
    });
    const ordinarySpec = [
      { body: "first-user", user: true },
      { body: "old-agent-1", user: false },
      { body: "latest-user", user: true },
      { body: "old-agent-2", user: false },
      { body: "recent-4", user: false },
      { body: "recent-3", user: false },
      { body: "recent-2", user: false },
      { body: "recent-1", user: false },
    ];
    const ordinaryCommentIds: string[] = [];
    for (let i = 0; i < ordinarySpec.length; i++) {
      const id = randomUUID();
      ordinaryCommentIds.push(id);
      await ctx.db.insert(issueComments).values({
        id,
        companyId: f.companyId,
        issueId: ordinaryId,
        authorType: ordinarySpec[i]!.user ? "user" : "agent",
        authorUserId: ordinarySpec[i]!.user ? f.userId : null,
        authorAgentId: ordinarySpec[i]!.user ? null : agent!.id,
        body: ordinarySpec[i]!.body,
        createdAt: new Date(Date.parse("2026-11-09T10:00:00.000Z") + i * 60_000),
      });
    }

    const ordinaryRes = await request(server).get(`/api/issues/${ordinaryId}/recent-comments`).expect(200);
    expect(ordinaryRes.body.hasMore).toBe(true);
    expect(ordinaryRes.body.latestCommentId).toBe(ordinaryCommentIds[7]);
    expect(ordinaryRes.body.comments.map((c: { body: string }) => c.body)).toEqual([
      "first-user",
      "latest-user",
      "recent-1",
      "recent-2",
      "recent-3",
      "recent-4",
    ]);

    // Conversation task with 22 comments: should return the 20 newest in desc order with hasMore = true.
    const conversationId = randomUUID();
    await ctx.db.insert(issues).values({
      id: conversationId,
      companyId: f.companyId,
      issueNumber: 902,
      identifier: "ORA-902",
      title: "Conversation oracle",
      description: "Chat",
      status: "in_progress",
      assigneeAgentId: agent!.id,
      conversationAgentId: agent!.id,
      conversationUserId: f.userId,
      conversationState: "waiting",
      responsibleUserId: f.userId,
      createdByUserId: f.userId,
    });
    const convCommentIds: string[] = [];
    for (let i = 0; i < 22; i++) {
      const id = randomUUID();
      convCommentIds.push(id);
      await ctx.db.insert(issueComments).values({
        id,
        companyId: f.companyId,
        issueId: conversationId,
        authorType: i % 2 === 0 ? "user" : "agent",
        authorUserId: i % 2 === 0 ? f.userId : null,
        authorAgentId: i % 2 === 0 ? null : agent!.id,
        body: `conv-${i}`,
        createdAt: new Date(Date.parse("2026-11-09T10:00:00.000Z") + i * 60_000),
      });
    }

    const convRes = await request(server).get(`/api/issues/${conversationId}/recent-comments`).expect(200);
    expect(convRes.body.hasMore).toBe(true);
    expect(convRes.body.comments).toHaveLength(20);
    expect(convRes.body.latestCommentId).toBe(convCommentIds[21]);
    expect(convRes.body.oldestCommentId).toBe(convCommentIds[2]);
    expect(convRes.body.comments[0].body).toBe("conv-21");
    expect(convRes.body.comments[19].body).toBe("conv-2");
  });

  it("includes project.created and company.skill_created sourceIssueId rows in bounded activity UNION ALL", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "ActivityUnion");
    const task = await seedTask(f.companyId, { userId: f.userId });
    const projectActivityId = randomUUID();
    const skillActivityId = randomUUID();
    await ctx.db.insert(activityLog).values([
      {
        id: projectActivityId,
        companyId: f.companyId,
        actorType: "user",
        actorId: f.userId,
        action: "project.created",
        entityType: "project",
        entityId: randomUUID(),
        details: { sourceIssueId: task.issueId },
        createdAt: new Date("2099-01-01T00:01:00.000Z"),
      },
      {
        id: skillActivityId,
        companyId: f.companyId,
        actorType: "user",
        actorId: f.userId,
        action: "company.skill_created",
        entityType: "company_skill",
        entityId: randomUUID(),
        details: { sourceIssueId: task.issueId },
        createdAt: new Date("2099-01-01T00:02:00.000Z"),
      },
    ]);

    const server = app(f.actor);
    const bounded = await request(server).get(`/api/issues/${task.issueId}/activity`).query({ limit: 10 }).expect(200);
    const bootstrap = await request(server).get(`/api/issues/${task.issueId}/chat-bootstrap`).expect(200);
    const boundedIds = bounded.body.map((row: { id: string }) => row.id);
    expect(boundedIds.slice(0, 2)).toEqual([skillActivityId, projectActivityId]);
    expect(bootstrap.body.recentActivity.map((row: { id: string }) => row.id)).toEqual(boundedIds);
  });

  it("matches /active-run on presenceForIssue fallback branches (queued without executionRunId and legacy null issueId)", async () => {
    const f = await seedCompanyWithBoardAccess(ctx.db, "PresenceFallback");
    const server = app(f.actor);

    // Case A: in_progress issue with executionRunId = null and a queued run for assignee.
    const [agentA] = await ctx.db
      .insert(agents)
      .values({ companyId: f.companyId, name: "Fallback Agent A", role: "engineer", adapterType: "process" })
      .returning();
    const issueA = randomUUID();
    const queuedRunId = randomUUID();
    await ctx.db.insert(issues).values({
      id: issueA,
      companyId: f.companyId,
      issueNumber: 910,
      identifier: "FBK-910",
      title: "Queued without executionRunId",
      description: "Test",
      status: "in_progress",
      assigneeAgentId: agentA!.id,
      executionRunId: null,
      responsibleUserId: f.userId,
      createdByUserId: f.userId,
    });
    await ctx.db.insert(heartbeatRuns).values({
      id: queuedRunId,
      companyId: f.companyId,
      agentId: agentA!.id,
      issueId: issueA,
      status: "queued",
      runtimeMode: "native",
      contextSnapshot: { issueId: issueA },
      createdAt: new Date("2026-11-09T11:55:00.000Z"),
    });
    const activeA = await request(server).get(`/api/issues/${issueA}/active-run`).expect(200);
    const bootstrapA = await request(server).get(`/api/issues/${issueA}/chat-bootstrap`).expect(200);
    expect(bootstrapA.body.activeRun).toEqual(activeA.body);

    // Case B: in_progress issue with executionRunId pointing to a legacy running run whose issue_id is null.
    const [agentB] = await ctx.db
      .insert(agents)
      .values({ companyId: f.companyId, name: "Fallback Agent B", role: "engineer", adapterType: "process" })
      .returning();
    const issueB = randomUUID();
    const legacyRunId = randomUUID();
    await ctx.db.insert(heartbeatRuns).values({
      id: legacyRunId,
      companyId: f.companyId,
      agentId: agentB!.id,
      issueId: null,
      status: "running",
      runtimeMode: "native",
      contextSnapshot: { issueId: issueB },
      startedAt: new Date("2026-11-09T11:56:00.000Z"),
    });
    await ctx.db.insert(issues).values({
      id: issueB,
      companyId: f.companyId,
      issueNumber: 911,
      identifier: "FBK-911",
      title: "Legacy run without issue_id column",
      description: "Test",
      status: "in_progress",
      assigneeAgentId: agentB!.id,
      executionRunId: legacyRunId,
      responsibleUserId: f.userId,
      createdByUserId: f.userId,
    });
    const activeB = await request(server).get(`/api/issues/${issueB}/active-run`).expect(200);
    const bootstrapB = await request(server).get(`/api/issues/${issueB}/chat-bootstrap`).expect(200);
    expect(bootstrapB.body.activeRun).toEqual(activeB.body);
  });
});
