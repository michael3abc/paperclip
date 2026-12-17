import { readFileSync, writeFileSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import express from "express";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import request from "supertest";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { activityLog, authUsers, companies, companyMemberships, heartbeatRuns, issueRecoveryActions, issueRelations, issues, issueThreadInteractions, projectAccessMembers, projects } from "@paperclipai/db";
import { actorMiddleware } from "../middleware/auth.js";
import { errorHandler } from "../middleware/error-handler.js";
import { authorizationReadScope } from "../services/authorization-read-scope.js";
import { issueRoutes } from "../routes/issues.js";
import { createLocalAgentJwt } from "../agent-auth-jwt.js";
import { boardSessionApp, seedBoardRouteFixture } from "./helpers/route-census-fixture.js";
import { describeEmbeddedPostgres, useEmbeddedPostgres } from "./helpers/route-test-harness.js";
import { createStatementCensus, formatStatementCensus } from "./helpers/statement-census.js";
import { issueService } from "../services/issues.js";
import { issueThreadInteractionService } from "../services/issue-thread-interactions.js";

const GOLDEN = new URL("./fixtures/issue-detail-response.json", import.meta.url);

function saveCensus(name: string, measured: unknown, body: unknown) {
  if (process.env.PAPERCLIP_QUERY_CENSUS_DIR) {
    writeFileSync(join(process.env.PAPERCLIP_QUERY_CENSUS_DIR, `${name}.json`), JSON.stringify({ measured, body }, null, 2));
  }
}

function normalizeResponse(body: unknown, issuePrefix: string) {
  const ids = new Map<string, string>();
  const text = JSON.stringify(body, null, 2)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => {
      if (!ids.has(id)) ids.set(id, `<id:${ids.size}>`);
      return ids.get(id)!;
    })
    .replace(/"[^"]*\/instances\/[^/"]+\//g, "\"<home>/")
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, "<time>")
    .replaceAll(issuePrefix, "<prefix>")
    .replace(/user-<id:\d+>/g, "<user>");
  return `${text}\n`;
}

describeEmbeddedPostgres("GET /api/issues/:id statements per request", () => {
  const ctx = useEmbeddedPostgres("issue-detail-statements-");

  async function seed() {
    const fixture = await seedBoardRouteFixture(ctx.db, "Detail");
    const [grandparent] = await ctx.db.insert(issues).values({
      companyId: fixture.companyId, title: "Detail grandparent", status: "todo", projectId: fixture.project.id,
      createdByUserId: fixture.userId, createdAt: new Date("2026-10-30T00:00:00.000Z"), updatedAt: new Date("2026-10-30T00:00:00.000Z"),
    }).returning();
    await ctx.db.update(issues).set({ parentId: grandparent!.id }).where(eq(issues.id, fixture.parent.id));
    const [blocker] = await ctx.db.insert(issues).values({
      companyId: fixture.companyId, title: "Detail blocker", status: "todo", createdByUserId: fixture.userId,
      createdAt: new Date("2026-10-31T00:00:00.000Z"), updatedAt: new Date("2026-10-31T00:00:00.000Z"),
    }).returning();
    await ctx.db.insert(issueRelations).values({
      companyId: fixture.companyId, issueId: blocker!.id, relatedIssueId: fixture.issue.id, type: "blocks",
    });
    await ctx.db.update(issues).set({ description: `Uses [@Detail project](project://${fixture.project.id})` })
      .where(eq(issues.id, fixture.issue.id));
    const [company] = await ctx.db.select({ issuePrefix: companies.issuePrefix }).from(companies)
      .where(eq(companies.id, fixture.companyId));
    return { ...fixture, grandparent: grandparent!, blocker: blocker!, issuePrefix: company!.issuePrefix };
  }

  // Explicit benchmark: both versions use the same owned DB and authenticated
  // actors. Archive the whole server graph so old routes cannot import a new
  // authorization/recovery helper and contaminate the baseline.
  it.skipIf(!process.env.PAPERCLIP_DETAIL_BASELINE)("compares complete board/agent detail responses and phase/statement costs", async () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const baseline = execFileSync("git", ["rev-parse", "--verify", `${process.env.PAPERCLIP_DETAIL_BASELINE}^{commit}`], { cwd: root, encoding: "utf8" }).trim();
    const directory = mkdtempSync(join(root, "server/.detail-baseline-"));
    const census = createStatementCensus(ctx.db);
    const client = ctx.db.$client;
    const unsafe = client.unsafe.bind(client);
    let capture: Map<string, unknown[]> | null = null;
    client.unsafe = ((query: string, parameters: unknown[] = [], options?: never) => {
      if (capture && /^(select|with)\b/i.test(query)) capture.set(query, parameters);
      return unsafe(query, parameters as never[], options);
    }) as typeof client.unsafe;
    vi.stubEnv("PAPERCLIP_AGENT_JWT_SECRET", randomUUID());
    try {
      const archive = join(directory, "baseline.tar");
      execFileSync("git", ["archive", `--output=${archive}`, baseline, "server/src", "server/package.json", "package.json"], { cwd: root });
      execFileSync("tar", ["-xf", archive, "-C", directory]);
      for (const name of ["packages", "skills", "scripts"]) symlinkSync(join(root, name), join(directory, name), "dir");
      const old = {
        routes: await import(`${directory}/server/src/routes/issues.ts`),
        auth: await import(`${directory}/server/src/middleware/auth.ts`),
        scope: await import(`${directory}/server/src/services/authorization-read-scope.ts`),
        errors: await import(`${directory}/server/src/middleware/error-handler.ts`),
      };
      const f = await seed();
      const foreign = await seedBoardRouteFixture(ctx.db, "Foreign");
      const [chat, recovery, created, privateTask, historical] = await ctx.db.insert(issues).values([
        { companyId: f.companyId, title: "Chat", status: "todo", assigneeAgentId: f.agent.id,
          conversationAgentId: f.agent.id, conversationUserId: f.userId, conversationSlot: 1, conversationState: "waiting" },
        { companyId: f.companyId, title: "Recovery", status: "blocked", assigneeAgentId: f.agent.id },
        { companyId: f.companyId, title: "Created", status: "todo", assigneeAgentId: f.agent.id, originIssueId: f.issue.id },
        { companyId: f.companyId, title: "Private", status: "todo", visibility: "private" },
        { companyId: f.companyId, title: "Historical created", status: "todo", assigneeAgentId: f.agent.id },
      ]).returning();
      await ctx.db.update(issues).set({ privacyRootIssueId: privateTask!.id }).where(eq(issues.id, privateTask!.id));
      const [run, failed] = await ctx.db.insert(heartbeatRuns).values([
        { companyId: f.companyId, agentId: f.agent.id, status: "running", runtimeMode: "legacy", scopeKind: "issue",
          issueId: f.issue.id, responsibleUserId: f.userId, contextSnapshot: { issueId: f.issue.id } },
        { companyId: f.companyId, agentId: f.agent.id, status: "failed", runtimeMode: "legacy", scopeKind: "issue",
          issueId: recovery!.id, contextSnapshot: { issueId: recovery!.id }, finishedAt: new Date("2026-11-01T00:00:00Z"), errorCode: "adapter_failed" },
      ]).returning();
      await ctx.db.update(issues).set({ originRunId: run!.id }).where(eq(issues.id, created!.id));
      await ctx.db.insert(activityLog).values({ companyId: f.companyId, actorType: "agent", actorId: f.agent.id,
        action: "issue.created", entityType: "issue", entityId: historical!.id, runId: run!.id });
      await ctx.db.insert(issueRecoveryActions).values({ companyId: f.companyId, sourceIssueId: recovery!.id,
        kind: "active_run_watchdog", cause: "legacy_execution_requires_reconciliation", status: "active", ownerType: "board",
        fingerprint: failed!.id, evidence: { runId: failed!.id, actionOutcome: "unknown", workspaceRestoreFailure: "restore_unsafe_archive" },
        nextAction: "Inspect saved work." });
      const hiddenRunCases: string[][] = [];
      for (const [name, binding] of [["created-foreign-run", foreign.issue.id], ["created-missing-run", randomUUID()]]) {
        const [hiddenRun] = await ctx.db.insert(heartbeatRuns).values({ companyId: f.companyId, agentId: f.agent.id,
          status: "succeeded", scopeKind: "issue", nativeIssueId: binding }).returning();
        const [child] = await ctx.db.insert(issues).values({ companyId: f.companyId, title: name!, status: "todo",
          originIssueId: f.issue.id, originRunId: hiddenRun!.id }).returning();
        hiddenRunCases.push([name!, child!.id]);
      }
      const token = createLocalAgentJwt(f.agent.id, f.companyId, "process", run!.id, f.userId)!;
      const makeApp = (before: boolean) => {
        const app = express();
        app.use(express.json());
        app.use((before ? old.auth.actorMiddleware : actorMiddleware)(ctx.db, { deploymentMode: "authenticated",
          resolveSession: async () => ({ session: { id: "detail-session", userId: f.userId },
            user: { id: f.userId, name: "Fixture", email: `${f.userId}@example.test` } }) }));
        app.use(before ? old.scope.authorizationReadScope : authorizationReadScope);
        app.use("/api", (before ? old.routes.issueRoutes : issueRoutes)(ctx.db, {} as never));
        app.use(before ? old.errors.errorHandler : errorHandler);
        return app;
      };
      const apps = [makeApp(true), makeApp(false)];
      const cases = [["ordinary", f.issue.id], ["chat", chat!.id], ["recovery", recovery!.id],
        ["created", created!.id], ["historical", historical!.id], ["private", privateTask!.id], ["foreign", foreign.issue.id], ...hiddenRunCases];
      const ordinaryResponses = new Map<string, unknown>();
      for (const actor of ["board", "agent"]) {
        for (const [name, id] of cases) {
          const samples: unknown[] = [];
          const queries = [new Map<string, unknown[]>(), new Map<string, unknown[]>()];
          let expected: unknown;
          for (let iteration = 0; iteration < 7; iteration++) {
            // Reverse the order on alternating samples to expose warm-cache bias.
            for (const version of iteration % 2 ? [1, 0] : [0, 1]) {
              let response: request.Response | undefined;
              const started = performance.now();
              capture = iteration === 2 ? queries[version]! : null;
              const measured = await census.measure(async () => {
                const pending = request(apps[version]!).get(`/api/issues/${id}`);
                if (actor === "agent") pending.set("Authorization", `Bearer ${token}`).set("X-Paperclip-Run-Id", run!.id);
                response = await pending;
              }, { stacks: iteration === 2 });
              const ms = performance.now() - started;
              capture = null;
              const complete = { status: response!.status, body: response!.body };
              if (expected === undefined) expected = complete;
              expect(complete, `${actor}/${name}/${version}`).toEqual(expected);
              if (["ordinary", "chat", "recovery", "created", "historical"].includes(name!)) expect(response!.status).toBe(200);
              if (name === "recovery") expect(response!.body.executionBlocker).not.toBeNull();
              if (name === "created" || name === "historical") expect(response!.body.createdFrom?.issue.id).toBe(f.issue.id);
              if (name?.startsWith("created-")) {
                expect(response!.status).toBe(200);
                expect(response!.body.createdFrom).toMatchObject({ issue: { id: f.issue.id }, run: null, agent: null });
              }
              if (name === "private" || name === "foreign") expect(response!.status).toBe(404);
              if (iteration >= 2) samples.push({ version: version ? "after" : "before", ms,
                timing: response!.headers["server-timing"], measured });
            }
          }
          const plans = [];
          for (const version of [0, 1]) for (const [query, parameters] of queries[version]!) {
            if (!/from "(?:issue_recovery_actions|activity_log|projects|project_goals|project_workspaces|goals)"/.test(query)) continue;
            const plan = await client.unsafe(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`, parameters as never[]);
            plans.push({ version: version ? "after" : "before", query, plan });
          }
          saveCensus(`comparison-${actor}-${name}`, { baseline, samples, plans }, normalizeResponse(expected, f.issuePrefix));
          if (name === "ordinary") ordinaryResponses.set(actor, expected);
        }
      }
      const bursts = [];
      for (let iteration = 0; iteration < 7; iteration++) for (const version of iteration % 2 ? [1, 0] : [0, 1]) {
        const requests: unknown[] = [];
        const started = performance.now();
        const measured = await census.measure(async () => {
          await Promise.all(Array.from({ length: 13 }, async (_, index) => {
            const pending = request(apps[version]!).get(`/api/issues/${f.issue.id}`);
            const actor = index === 0 ? "board" : "agent";
            if (actor === "agent") pending.set("Authorization", `Bearer ${token}`).set("X-Paperclip-Run-Id", run!.id);
            const response = await pending;
            expect({ status: response.status, body: response.body }).toEqual(ordinaryResponses.get(actor));
            requests.push({ actor, ms: performance.now() - started, timing: response.headers["server-timing"] });
          }));
        });
        if (iteration >= 2) bursts.push({ version: version ? "after" : "before", ms: performance.now() - started,
          statements: measured.statements, requests });
      }
      saveCensus("comparison-mixed-burst", { baseline, samples: bursts }, { board: 1, agent: 12 });
      await ctx.db.delete(companyMemberships).where(eq(companyMemberships.principalId, f.userId));
      for (const actor of ["board", "agent"]) {
        const responses = [];
        for (const app of apps) {
          const pending = request(app).get(`/api/issues/${f.issue.id}`);
          if (actor === "agent") pending.set("Authorization", `Bearer ${token}`).set("X-Paperclip-Run-Id", run!.id);
          const response = await pending;
          responses.push({ status: response.status, body: response.body });
        }
        expect(responses[1]).toEqual(responses[0]);
        expect(responses[0]!.status).toBe(actor === "board" ? 404 : 403);
        saveCensus(`comparison-${actor}-revoked`, { baseline }, normalizeResponse(responses[0], f.issuePrefix));
      }
    } finally {
      client.unsafe = unsafe;
      census.uninstall();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  }, 300_000);

  it("answers the issue detail with the same JSON in fewer statements", async () => {
    const census = createStatementCensus(ctx.db);
    try {
      const fixture = await seed();
      const app = boardSessionApp(ctx.db, () => fixture.userId);
      const path = `/api/issues/${fixture.issue.id}`;
      await request(app).get(path).expect(200);
      let response: request.Response | undefined;
      const measured = await census.measure(async () => {
        response = await request(app).get(path).expect(200);
      }, { stacks: true });

      const normalized = normalizeResponse(response!.body, fixture.issuePrefix);
      saveCensus("detail", measured, normalized);
      if (process.env.PAPERCLIP_WRITE_ISSUE_DETAIL_GOLDEN) writeFileSync(GOLDEN, normalized);
      expect(normalized).toBe(readFileSync(GOLDEN, "utf8"));
      expect(response!.body.ancestors.map((ancestor: { id: string }) => ancestor.id))
        .toEqual([fixture.parent.id, fixture.grandparent.id]);
      expect(response!.body.blockedBy.map((relation: { id: string }) => relation.id)).toEqual([fixture.blocker.id]);
      expect(response!.body.mentionedProjects.map((project: { id: string }) => project.id)).toEqual([fixture.project.id]);
      // HOM-1560: the detail blocker selection runs in its own short transaction that
      // turns JIT off for that one statement (BEGIN, set_config, COMMIT = 3 statements).
      // The ceiling is the previous one plus exactly those 3.
      expect(measured.statements, formatStatementCensus(path, measured, 80)).toBeLessThanOrEqual(57);
    } finally {
      census.uninstall();
    }
  }, 60_000);

  it("bounds detail queries with several comments, interactions, relations and mentioned projects", async () => {
    const fixture = await seed();
    // Let router startup issue its trace cleanup before measuring the first GET.
    const app = boardSessionApp(ctx.db, () => fixture.userId);
    const mentioned = await ctx.db.insert(projects).values(Array.from({ length: 6 }, (_, index) => ({
      companyId: fixture.companyId, name: `Mention ${index}`,
    }))).returning();
    await ctx.db.update(issues).set({ description: [fixture.project, ...mentioned]
      .map(project => `[@${project.name}](project://${project.id})`).join(" ") }).where(eq(issues.id, fixture.issue.id));
    const blockers = await ctx.db.insert(issues).values(Array.from({ length: 4 }, (_, index) => ({
      companyId: fixture.companyId, title: `Blocker ${index}`, status: "todo" as const,
    }))).returning();
    await ctx.db.insert(issueRelations).values(blockers.map(blocker => ({
      companyId: fixture.companyId, issueId: blocker.id, relatedIssueId: fixture.issue.id, type: "blocks" as const,
    })));
    await ctx.db.insert(issueThreadInteractions).values(Array.from({ length: 6 }, (_, index): typeof issueThreadInteractions.$inferInsert => ({
      companyId: fixture.companyId, issueId: fixture.issue.id, kind: "ask_user_questions" as const, status: "pending" as const,
      effectiveResolverPolicy: "human_only" as const, payload: { version: 1, questions: [{ id: `q${index}`, prompt: `Question ${index}`, selectionMode: "single", options: [] }] },
    })));
    const census = createStatementCensus(ctx.db);
    try {
      let response: request.Response | undefined;
      const path = `/api/issues/${fixture.issue.id}`;
      const measured = await census.measure(async () => { response = await request(app).get(path).expect(200); }, { stacks: true });
      saveCensus("detail-many", measured, normalizeResponse(response!.body, fixture.issuePrefix));
      expect(response!.body.blockedBy).toHaveLength(5);
      expect(response!.body.mentionedProjects.map((project: { id: string }) => project.id)).toEqual([fixture.project.id, ...mentioned.map(project => project.id)]);
      // HOM-1560: the detail blocker selection runs in its own short transaction that
      // turns JIT off for that one statement (BEGIN, set_config, COMMIT = 3 statements).
      // The ceiling is the previous one plus exactly those 3.
      expect(measured.statements, formatStatementCensus(path, measured, 80)).toBeLessThanOrEqual(59);
    } finally {
      census.uninstall();
    }
  }, 60_000);

  it("measures the single-task and five-task chat bootstrap separately", async () => {
    const fixture = await seed();
    // Mount before the fixture insert so the agent router's startup trace
    // cleanup runs outside the census. Both bootstrap requests stay cold.
    const app = boardSessionApp(ctx.db, () => fixture.userId);
    const tasks = await ctx.db.insert(issues).values(Array.from({ length: 4 }, (_, index) => ({
      companyId: fixture.companyId, title: `Saved chat ${index}`, status: "todo", assigneeAgentId: fixture.agent.id,
      conversationAgentId: fixture.agent.id, conversationUserId: fixture.userId, conversationSlot: index + 2,
      conversationState: "waiting" as const,
    }))).returning();
    const census = createStatementCensus(ctx.db);
    try {
      for (const [name, path] of [
        ["bootstrap-single", `/api/issues/${fixture.issue.id}/chat-bootstrap`],
        ["bootstrap-five", `/api/companies/${fixture.companyId}/issues/chat-bootstrap?ids=${[fixture.issue, ...tasks].map(task => task.id).join(",")}`],
      ]) {
        let response: request.Response | undefined;
        const measured = await census.measure(async () => { response = await request(app).get(path!).expect(200); }, { stacks: true });
        saveCensus(name!, measured, normalizeResponse(response!.body, fixture.issuePrefix));
        expect(measured.statements, formatStatementCensus(name!, measured)).toBeLessThanOrEqual(name === "bootstrap-five" ? 72 : 26);
        if (name === "bootstrap-five") expect(response!.body.items).toHaveLength(5);
        else expect(response!.body.issue.id).toBe(fixture.issue.id);
      }
    } finally {
      census.uninstall();
    }
  }, 60_000);

  it("keeps task-project and mention privacy fresh across grants and revocations", async () => {
    const fixture = await seed();
    const [privateMention] = await ctx.db.insert(projects).values({ companyId: fixture.companyId, name: "Private mention", visibility: "private" }).returning();
    const foreign = await seedBoardRouteFixture(ctx.db, "Foreign project");
    await ctx.db.update(projects).set({ visibility: "private" }).where(eq(projects.id, fixture.project.id));
    await ctx.db.update(issues).set({ description: [fixture.project.id, privateMention!.id, foreign.project.id, randomUUID()]
      .map(id => `[Project](project://${id})`).join(" ") }).where(eq(issues.id, fixture.issue.id));
    const app = boardSessionApp(ctx.db, () => fixture.userId);
    const path = `/api/issues/${fixture.issue.id}`;
    const hidden = await request(app).get(path).expect(200);
    expect(hidden.body.project).toBeNull();
    expect(hidden.body.mentionedProjects).toEqual([]);
    const grants = await ctx.db.insert(projectAccessMembers).values([fixture.project, privateMention!].map(project => ({
      companyId: fixture.companyId, projectId: project.id, subjectType: "user", subjectId: fixture.userId,
    }))).returning();
    const visible = await request(app).get(path).expect(200);
    expect(visible.body.project.id).toBe(fixture.project.id);
    expect(visible.body.mentionedProjects.map((project: { id: string }) => project.id)).toEqual([fixture.project.id, privateMention!.id]);
    for (const grant of grants) await ctx.db.delete(projectAccessMembers).where(eq(projectAccessMembers.id, grant.id));
    const revoked = await request(app).get(path).expect(200);
    expect(revoked.body.project).toBeNull();
    expect(revoked.body.mentionedProjects).toEqual([]);
  }, 60_000);

  it("keeps the access rules: another company's user, a missing issue and a hidden issue", async () => {
    const fixture = await seed();
    const outsider = await seedBoardRouteFixture(ctx.db, "Outsider");
    const [hidden] = await ctx.db.insert(issues).values({
      companyId: fixture.companyId, title: "Hidden", status: "todo", hiddenAt: new Date(),
    }).returning();
    const memberApp = boardSessionApp(ctx.db, () => fixture.userId);
    const outsiderApp = boardSessionApp(ctx.db, () => outsider.userId);
    const anonymousApp = boardSessionApp(ctx.db, () => null);

    const statuses = {
      outsiderReadsMemberIssue: (await request(outsiderApp).get(`/api/issues/${fixture.issue.id}`)).status,
      memberReadsOtherCompanyIssue: (await request(memberApp).get(`/api/issues/${outsider.issue.id}`)).status,
      memberReadsMissingIssue: (await request(memberApp).get(`/api/issues/${randomUUID()}`)).status,
      anonymousReadsMemberIssue: (await request(anonymousApp).get(`/api/issues/${fixture.issue.id}`)).status,
    };
    expect(statuses).toEqual({
      outsiderReadsMemberIssue: 404,
      memberReadsOtherCompanyIssue: 404,
      memberReadsMissingIssue: 404,
      anonymousReadsMemberIssue: 404,
    });
    const hiddenResponse = await request(memberApp).get(`/api/issues/${hidden!.id}`);
    expect(hiddenResponse.status).toBe(200);
    expect(hiddenResponse.body.hiddenAt).not.toBeNull();
  }, 60_000);

  it("denies the very next request after the membership is removed", async () => {
    const fixture = await seed();
    const app = boardSessionApp(ctx.db, () => fixture.userId);
    await request(app).get(`/api/issues/${fixture.issue.id}`).expect(200);
    await ctx.db.delete(companyMemberships).where(eq(companyMemberships.principalId, fixture.userId));
    await request(app).get(`/api/issues/${fixture.issue.id}`).expect(404);
    await ctx.db.delete(authUsers).where(eq(authUsers.id, fixture.userId));
  }, 60_000);
  it("walks the ancestor chain nearest first, stops at a cycle and ignores a task that is its own parent", async () => {
    const fixture = await seed();
    const svc = issueService(ctx.db);
    await ctx.db.update(issues).set({ parentId: fixture.parent.id }).where(eq(issues.id, fixture.grandparent.id));
    const expected = [fixture.parent.id, fixture.grandparent.id];
    expect((await svc.getAncestors(fixture.issue.id)).map((ancestor) => ancestor.id)).toEqual(expected);
    expect((await svc.getAncestors(fixture.issue.id, { parentId: fixture.parent.id })).map((ancestor) => ancestor.id)).toEqual(expected);
    await ctx.db.update(issues).set({ parentId: fixture.blocker.id }).where(eq(issues.id, fixture.blocker.id));
    expect(await svc.getAncestors(fixture.blocker.id)).toEqual([]);
  }, 60_000);
  it("answers the interactions poll without reading the issue again", async () => {
    const census = createStatementCensus(ctx.db);
    try {
      const fixture = await seed();
      const app = boardSessionApp(ctx.db, () => fixture.userId);
      const path = `/api/issues/${fixture.issue.id}/interactions`;
      await request(app).get(path).expect(200);
      let response: request.Response | undefined;
      const measured = await census.measure(async () => {
        response = await request(app).get(path).expect(200);
      });
      const expected = await issueThreadInteractionService(ctx.db).listForIssue(fixture.issue.id);
      expect(response!.body).toEqual(JSON.parse(JSON.stringify(expected)));
      expect(measured.shapes.filter((shape) => shape.shape.startsWith('select "status", "company_id", "execution_workspace_id" from "issues"'))).toEqual([]);
      expect(measured.statements, formatStatementCensus(path, measured, 20)).toBeLessThanOrEqual(10);
    } finally {
      census.uninstall();
    }
  }, 60_000);
});
