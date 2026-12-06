import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import request from "supertest";
import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { authUsers, companies, companyMemberships, issueRelations, issues, issueThreadInteractions, projectAccessMembers, projects } from "@paperclipai/db";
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
      expect(measured.statements, formatStatementCensus(path, measured, 80)).toBeLessThanOrEqual(54);
    } finally {
      census.uninstall();
    }
  }, 60_000);

  it("bounds detail queries with several comments, interactions, relations and mentioned projects", async () => {
    const fixture = await seed();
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
      const app = boardSessionApp(ctx.db, () => fixture.userId);
      let response: request.Response | undefined;
      const path = `/api/issues/${fixture.issue.id}`;
      const measured = await census.measure(async () => { response = await request(app).get(path).expect(200); }, { stacks: true });
      saveCensus("detail-many", measured, normalizeResponse(response!.body, fixture.issuePrefix));
      expect(response!.body.blockedBy).toHaveLength(5);
      expect(response!.body.mentionedProjects.map((project: { id: string }) => project.id)).toEqual([fixture.project.id, ...mentioned.map(project => project.id)]);
      expect(measured.statements, formatStatementCensus(path, measured, 80)).toBeLessThanOrEqual(56);
    } finally {
      census.uninstall();
    }
  }, 60_000);

  it("measures the single-task and five-task chat bootstrap separately", async () => {
    const fixture = await seed();
    const tasks = await ctx.db.insert(issues).values(Array.from({ length: 4 }, (_, index) => ({
      companyId: fixture.companyId, title: `Saved chat ${index}`, status: "todo", assigneeAgentId: fixture.agent.id,
      conversationAgentId: fixture.agent.id, conversationUserId: fixture.userId, conversationSlot: index + 2,
      conversationState: "waiting" as const,
    }))).returning();
    const census = createStatementCensus(ctx.db);
    try {
      const app = boardSessionApp(ctx.db, () => fixture.userId);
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
