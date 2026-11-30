import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ get: vi.fn(), document: vi.fn(), decide: vi.fn() }));
vi.mock("../services/issues.js", () => ({ issueService: () => ({ getById: mocks.get }) }));
vi.mock("../services/documents.js", () => ({ documentService: () => ({ getIssueDocumentByKey: mocks.document }) }));
vi.mock("../services/access.js", () => ({ accessService: () => ({ decide: mocks.decide }) }));
import { issueProgressRoutes } from "../routes/issue-progress.js";
const id = "23a807d3-ab8f-4f39-bb02-0c619deeb360";
const board = { type: "board", source: "session", userId: "owner", companyIds: ["company"], isInstanceAdmin: false };
function app(actor: Record<string, unknown> = board) {
  const app = express();
  app.use((req, _res, next) => { req.actor = actor as typeof req.actor; next(); });
  app.use("/api", issueProgressRoutes({} as never));
  app.use((error: { status?: number; message: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(error.status ?? 500).json({ error: error.message }));
  return app;
}
beforeEach(() => {
  vi.clearAllMocks(); mocks.get.mockResolvedValue({ id, companyId: "company", status: "in_progress", projectId: null, parentId: null, assigneeAgentId: null, assigneeUserId: null });
  mocks.decide.mockResolvedValue({ allowed: true }); mocks.document.mockResolvedValue(null);
});
describe("GET issue progress", () => {
  it.each([id, "HOM-123"])("resolves %s and returns exists:false without a document", async ref => {
    const response = await request(app()).get(`/api/issues/${ref}/progress`);
    expect(response.status).toBe(200); expect(response.body).toMatchObject({ issueId: id, exists: false, tracks: [] });
    expect(mocks.get).toHaveBeenCalledWith(ref); expect(mocks.document).toHaveBeenCalledWith(id, "progress");
    expect(response.headers["cache-control"]).toBe("no-store");
  });
  it("allows same-company agents and returns normalized declared tracks", async () => {
    mocks.document.mockResolvedValue({ body: '{"type":"progress","v":1}\n{"id":"audit","label":"Audit","state":"running","current":12,"total":40}', latestRevisionId: "rev", updatedAt: new Date() });
    const response = await request(app({ type: "agent", companyId: "company", agentId: "agent" })).get(`/api/issues/${id}/progress`);
    expect(response.status).toBe(200); expect(response.body.tracks[0].live).toMatchObject({ current: 12, total: 40, percent: 30 });
  });
  it("hides foreign-company issues before reading documents or checking resource access", async () => {
    const response = await request(app({ type: "agent", companyId: "other", agentId: "agent" })).get(`/api/issues/${id}/progress`);
    expect(response.status).toBe(404); expect(mocks.document).not.toHaveBeenCalled(); expect(mocks.decide).not.toHaveBeenCalled();
  });
  it("gives identical 404 for missing and private/unreadable issues", async () => {
    mocks.decide.mockResolvedValue({ allowed: false, reason: "deny_issue_private" });
    const denied = await request(app()).get(`/api/issues/${id}/progress`);
    mocks.get.mockResolvedValue(null);
    const absent = await request(app()).get(`/api/issues/${id}/progress`);
    expect(denied.status).toBe(404); expect(absent.status).toBe(404); expect(denied.body).toEqual(absent.body); expect(mocks.document).not.toHaveBeenCalled();
  });
});
