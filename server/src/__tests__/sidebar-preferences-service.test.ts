import { randomUUID } from "node:crypto";
import express from "express";
import request from "supertest";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activityLog, companies, companyUserSidebarPreferences, createDb } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { errorHandler } from "../middleware/index.js";
import { sidebarPreferenceRoutes } from "../routes/sidebar-preferences.js";
import { sidebarPreferenceService } from "../services/sidebar-preferences.js";

const support = await getEmbeddedPostgresTestSupport();
if (!support.supported) console.warn(`Sidebar preference database tests unavailable: ${support.reason}`);

const PROJECT_A = "11111111-1111-4111-8111-111111111111";
const PROJECT_B = "22222222-2222-4222-8222-222222222222";
const AGENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

(support.supported ? describe : describe.skip)("company sidebar project order", () => {
  let db: ReturnType<typeof createDb>;
  let temp: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;

  beforeAll(async () => {
    temp = await startEmbeddedPostgresTestDatabase("paperclip-sidebar-preferences-");
    db = createDb(temp.connectionString);
  }, 30_000);
  afterAll(async () => {
    await temp?.cleanup();
  });

  const actor = (
    companyId: string,
    userId: string,
    membershipRole: "owner" | "viewer" = "owner",
  ): Express.Request["actor"] => ({
    type: "board",
    source: "session",
    userId,
    companyIds: [companyId],
    memberships: [{ companyId, membershipRole, status: "active" }],
  });
  const app = (identity: Express.Request["actor"]) => {
    const result = express();
    result.use(express.json());
    result.use((req, _res, next) => {
      req.actor = identity;
      next();
    });
    result.use("/api", sidebarPreferenceRoutes(db));
    result.use(errorHandler);
    return result;
  };
  async function company() {
    const id = randomUUID();
    await db.insert(companies).values({ id, name: "Sidebar preference test", issuePrefix: `S${id.slice(0, 7)}` });
    return id;
  }
  const url = (companyId: string) => `/api/companies/${companyId}/sidebar-preferences/me`;

  it("returns empty project order without creating a row", async () => {
    const companyId = await company();
    const userId = randomUUID();
    expect(await sidebarPreferenceService(db).getProjectOrder(companyId, userId)).toEqual({ orderedIds: [], updatedAt: null });
    expect((await request(app(actor(companyId, userId))).get(url(companyId)).expect(200)).body)
      .toEqual({ orderedIds: [], updatedAt: null });
    expect(await db.select().from(companyUserSidebarPreferences).where(eq(companyUserSidebarPreferences.userId, userId)))
      .toHaveLength(0);
  });

  it("leaves the retired storage column untouched and excludes it from responses", async () => {
    const companyId = await company();
    const userId = randomUUID();
    await db.insert(companyUserSidebarPreferences).values({ companyId, userId,
      projectOrder: [PROJECT_A], excludedPmStatusAgentIds: [AGENT_A, AGENT_B] });
    const owner = app(actor(companyId, userId));
    const saved = await request(owner).put(url(companyId)).send({ orderedIds: [PROJECT_B, PROJECT_A] }).expect(200);
    expect(saved.body.orderedIds).toEqual([PROJECT_B, PROJECT_A]);
    expect(saved.body).not.toHaveProperty("excludedPmStatusAgentIds");
    const reread = await request(owner).get(url(companyId)).expect(200);
    expect(reread.body).toEqual(saved.body);
    const [row] = await db.select().from(companyUserSidebarPreferences)
      .where(and(eq(companyUserSidebarPreferences.companyId, companyId), eq(companyUserSidebarPreferences.userId, userId)));
    expect(row?.excludedPmStatusAgentIds).toEqual([AGENT_A, AGENT_B]);
  });

  it("normalizes duplicate projects and rejects malformed, empty and retired payloads", async () => {
    const companyId = await company();
    const userId = randomUUID();
    const owner = app(actor(companyId, userId));
    const saved = await request(owner).put(url(companyId)).send({ orderedIds: [PROJECT_A, PROJECT_B, PROJECT_A] }).expect(200);
    expect(saved.body.orderedIds).toEqual([PROJECT_A, PROJECT_B]);
    for (const payload of [{}, { orderedIds: ["bad"] }, { excludedPmStatusAgentIds: [] },
      { orderedIds: [PROJECT_A], excludedPmStatusAgentIds: [AGENT_A] }]) {
      await request(owner).put(url(companyId)).send(payload).expect(400);
    }
    expect((await request(owner).get(url(companyId)).expect(200)).body.orderedIds).toEqual([PROJECT_A, PROJECT_B]);
  });

  it("isolates users and companies, enforces permissions and audits order writes", async () => {
    const first = await company();
    const second = await company();
    const userId = randomUUID();
    const otherUser = randomUUID();
    await request(app(actor(first, userId))).put(url(first)).send({ orderedIds: [PROJECT_A] }).expect(200);
    expect((await request(app(actor(first, otherUser))).get(url(first)).expect(200)).body.orderedIds).toEqual([]);
    expect((await request(app(actor(second, userId))).get(url(second)).expect(200)).body.orderedIds).toEqual([]);
    await request(app(actor(first, otherUser, "viewer"))).get(url(first)).expect(200);
    for (const identity of [actor(first, otherUser, "viewer"), actor(second, userId),
      { type: "agent", source: "agent_key", companyId: first, agentId: randomUUID() } as Express.Request["actor"]]) {
      await request(app(identity)).put(url(first)).send({ orderedIds: [PROJECT_B] }).expect(403);
    }
    expect((await sidebarPreferenceService(db).getProjectOrder(first, userId)).orderedIds).toEqual([PROJECT_A]);
    const events = await db.select().from(activityLog).where(and(eq(activityLog.companyId, first),
      eq(activityLog.action, "sidebar_preferences.project_order_updated")));
    expect(events).toHaveLength(1);
    expect(events[0]?.details).toEqual({ userId, orderedIds: [PROJECT_A] });
  });
});
