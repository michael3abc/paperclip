import express from "express";
import request from "supertest";
import { errorHandler } from "../middleware/error-handler.js";
import { groupChatRoutes } from "../routes/group-chats.js";
import { postInput } from "../services/group-chat-input.js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { agents, companies, createDb, issueComments, issues, type Db } from "@paperclipai/db";
import { startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { groupChatService, planGroupDiscussion } from "../services/group-chats.js";
import { buildLowTrustSourceTrust } from "../services/source-trust.js";
import { issueService } from "../services/issues.js";

describe("private group discussions", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: Db;
  const owner = { type: "board", source: "local_implicit", userId: "local-board" } as const;
  beforeAll(async () => {
    database = await startEmbeddedPostgresTestDatabase("group-discussion-");
    db = createDb(database.connectionString);
  }, 120_000);
  afterAll(async () => { await db?.$client.end({ timeout: 1 }); await database?.cleanup(); });
  async function fixture() {
    const [company] = await db.insert(companies).values({
      name: "Groups", issuePrefix: "G" + randomUUID().slice(0, 6).toUpperCase(),
    }).returning();
    const id = company!.id;
    const speakers = await db.insert(agents).values(["A", "B", "C"].map(name => ({
      name, companyId: id, adapterType: "process", status: "idle",
    }))).returning();
    const [a, b, c] = speakers.map(s => s.id);
    const wakeup = vi.fn(async () => null);
    const svc = groupChatService(db, { wakeup, cancelRun: vi.fn() });
    const group = await svc.edit(id, owner, { name: "設計", agentIds: [a!, b!] });
    const run = svc.deliveryTask.run;
    const tasks = async () => (await db.select().from(issues).where(eq(issues.companyId, id))
      .orderBy(issues.issueNumber)).filter(i => i.originKind === "group_turn");
    const reply = async (i: number, body: string) => {
      const task = (await tasks())[i]!;
      await db.insert(issueComments).values({ companyId: id, issueId: task.id, authorAgentId: task.assigneeAgentId, authorType: "agent", body });
      await issueService(db).update(task.id, { status: "done", actorUserId: owner.userId });
    };
    const post = (mode: "mention" | "everyone" | "round", agentIds: string[] = []) =>
      postInput.parse({ requestId: randomUUID(), body: "聊聊", mode, agentIds });
    return { id, svc, group, a: a!, b: b!, c: c!, wakeup, post, tasks, reply, run };
  }

  it("accepts personal sessions but refuses delegated and API credentials for the same owner", async () => {
    const f = await fixture();
    for (const source of ["session", "cloud_tenant", "board_key", "mcp_oauth"] as const) {
      const app = express();
      app.use((req, _res, next) => {
        req.actor = { type: "board", source, userId: owner.userId, companyIds: [f.id] };
        next();
      });
      app.use("/api", groupChatRoutes(f.svc));
      app.use(errorHandler);
      const res = await request(app).get(`/api/companies/${f.id}/chat-groups`);
      if (source === "session" || source === "cloud_tenant") {
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject([{ id: f.group.id }]);
      } else expect(res.status).toBe(403);
    }
  });

  it("isolates private membership and notes without a wake", async () => {
    const f = await fixture();
    const stranger = { ...owner, userId: "someone-else" };
    expect(await f.svc.list(f.id, stranger)).toEqual([]);
    await expect(f.svc.read(f.id, stranger, f.group.id)).rejects.toThrow("找不到");
    await expect(f.svc.edit(f.id, owner, { name: "x", agentIds: [randomUUID()] })).rejects.toThrow("同公司");
    await expect(f.svc.post(f.id, owner, f.group.id, undefined, f.post("mention", [f.c]))).rejects.toThrow("群組內");
    await f.svc.post(f.id, owner, f.group.id, undefined, f.post("mention"));
    await f.run();
    expect(f.wakeup).not.toHaveBeenCalled();
    expect(await f.svc.read(f.id, owner, f.group.id)).toHaveLength(1);
  });

  it("serializes A/B/A with prior replies and human follow-ups, never a fourth wake", async () => {
    const f = await fixture();
    const request = f.post("round", [f.a, f.b]);
    const root = await f.svc.post(f.id, owner, f.group.id, undefined, request);
    expect(await f.svc.post(f.id, owner, f.group.id, undefined, request)).toEqual(root);
    await Promise.all([f.run(), f.run()]);
    expect(f.wakeup).toHaveBeenCalledTimes(1);
    await f.svc.post(f.id, owner, f.group.id, root.id, { ...f.post("mention"), body: "加上成本" });
    await f.reply(0, "每月 10");
    await f.run();
    const second = (await f.tasks())[1]!;
    expect(second.description).toContain("加上成本");
    expect(second.description).toContain("每月 10");
    expect(second.workMode).toBe("ask");
    expect(second.channelId).toBe(f.group.id);
    expect(second.visibility).toBe("private");
    await f.reply(1, "太貴了");
    await f.run();
    expect((await f.tasks())[2]?.description).toContain("太貴了");
    await f.reply(2, "改為 8");
    await f.run();
    await f.run();
    expect(f.wakeup).toHaveBeenCalledTimes(3);
    expect((await f.tasks()).map(t => t.assigneeAgentId)).toEqual([f.a, f.b, f.a]);
    const lines = await f.svc.read(f.id, owner, f.group.id, root.id);
    expect(lines.map(r => "body" in r && r.body)).toEqual(["聊聊", "加上成本", "每月 10", "太貴了", "改為 8"]);
    expect(lines[0]).toMatchObject({ discussion: { active: false } });
  });

  it("fans out once and stops without publishing late results or removing active speakers", async () => {
    const f = await fixture();
    const root = await f.svc.post(f.id, owner, f.group.id, undefined, f.post("everyone"));
    await f.run();
    expect(f.wakeup).toHaveBeenCalledTimes(2);
    await expect(f.svc.edit(f.id, owner, { name: "x", agentIds: [f.a] }, f.group.id)).rejects.toThrow("停止");
    const [request] = await f.svc.read(f.id, owner, f.group.id, root.id);
    await f.svc.stop(f.id, owner, f.group.id, root.id, request!.id);
    expect((await f.tasks()).map(t => t.status)).toEqual(["cancelled", "cancelled"]);
    await f.svc.edit(f.id, owner, { name: "x", agentIds: [f.a] }, f.group.id);
    await f.run();
    expect(await f.svc.read(f.id, owner, f.group.id, root.id)).toHaveLength(1);
    await expect(f.svc.post(f.id, owner, f.group.id, root.id, f.post("mention", [f.b]))).rejects.toThrow();
  });

  it("blocks terminated identities, repeat picks and attempts to exceed the round limit", async () => {
    const f = await fixture();
    await db.update(agents).set({ status: "terminated" }).where(eq(agents.id, f.b));
    await expect(f.svc.post(f.id, owner, f.group.id, undefined, f.post("everyone"))).rejects.toThrow("終止");
    expect(() => f.post("round", [f.a, f.a])).toThrow();
    expect(() => planGroupDiscussion(f.post("round", [f.a]), [f.a])).toThrow();
    expect(() => postInput.parse({ ...f.post("mention"), limit: 13 })).toThrow();
    expect(f.wakeup).not.toHaveBeenCalled();
  });

  it("rechecks a paused next speaker without starting later turns", async () => {
    const f = await fixture();
    const root = await f.svc.post(f.id, owner, f.group.id, undefined, f.post("round", [f.a, f.b]));
    await f.run();
    await f.reply(0, "first");
    await db.update(agents).set({ status: "paused" }).where(eq(agents.id, f.b));
    await f.run();
    expect(f.wakeup).toHaveBeenCalledTimes(1);
    expect((await f.svc.read(f.id, owner, f.group.id, root.id))[0]).toMatchObject({
      discussion: { active: false, turns: [{ state: "answered" }, { state: "failed" }, { state: "stopped" }] },
    });
  });

  it("does not forward quarantined text to the next speaker", async () => {
    const f = await fixture();
    await f.svc.post(f.id, owner, f.group.id, undefined, f.post("round", [f.a, f.b]));
    await f.run();
    await f.reply(0, "quarantined-test-marker");
    const [first] = await f.tasks();
    await db.update(issueComments).set({ sourceTrust: buildLowTrustSourceTrust({ issueId: first!.id, agentId: f.a }) })
      .where(eq(issueComments.issueId, first!.id));
    await f.run();
    expect((await f.tasks())[1]!.description).not.toContain("quarantined-test-marker");
  });

  it("times out without handing off, including after a fresh worker starts", async () => {
    const f = await fixture();
    const root = await f.svc.post(f.id, owner, f.group.id, undefined, f.post("round", [f.a, f.b]));
    await f.run();
    const restarted = groupChatService(db, { wakeup: f.wakeup, cancelRun: vi.fn() });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60_000);
    try { await restarted.deliveryTask.run(); } finally { clock.mockRestore(); }
    const tasks = await f.tasks();
    expect(tasks.map(t => t.status)).toEqual(["cancelled"]);
    expect(f.wakeup).toHaveBeenCalledTimes(1);
    expect((await f.svc.read(f.id, owner, f.group.id, root.id))[0]).toMatchObject({ discussion: { active: false } });
  });
});
