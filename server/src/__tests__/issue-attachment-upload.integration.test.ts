import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import express from "express";
import request from "supertest";
import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { agents, assets, authUsers, issueAttachments, issues } from "@paperclipai/db";
import { eq } from "drizzle-orm";
import { MAX_ATTACHMENT_BYTES } from "../attachment-types.js";
import { errorHandler } from "../middleware/error-handler.js";
import { healthRoutes } from "../routes/health.js";
import { issueRoutes } from "../routes/issues.js";
import { createLocalDiskStorageProvider } from "../storage/local-disk-provider.js";
import { createStorageService } from "../storage/service.js";
import {
  describeEmbeddedPostgres,
  seedCompanyWithBoardAccess,
  useEmbeddedPostgres,
} from "./helpers/route-test-harness.js";

vi.hoisted(() => vi.stubEnv("PAPERCLIP_ATTACHMENT_MAX_BYTES", "52428800"));

const fixture = new URL("../../../tests/fixtures/issue-attachment-upload-limit.json", import.meta.url);
const boundary = "paperclip-upload-integration";
const header = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="report.txt"\r\nContent-Type: text/plain\r\n\r\n`;
const footer = `\r\n--${boundary}--\r\n`;

it("serves the configured attachment limit through the shared UI fixture", async () => {
  const app = express().use("/api/health", healthRoutes());
  const response = await request(app).get("/api/health/attachment-upload-limit").expect(200);
  expect(response.body).toEqual({ maxBytes: MAX_ATTACHMENT_BYTES });
  if (process.env.UPDATE_ATTACHMENT_LIMIT_FIXTURE === "1") {
    await writeFile(fixture, response.text + "\n");
  }
  expect(response.body).toEqual(JSON.parse(await readFile(fixture, "utf8")));
});

describeEmbeddedPostgres("issue attachment upload request bodies", () => {
  const ctx = useEmbeddedPostgres("paperclip-issue-attachment-upload-");
  let server: Server;
  let storageDir: string;
  let companyId: string;
  const issueId = randomUUID();
  const foreignIssueId = randomUUID();
  const conversationId = randomUUID();
  const missingId = randomUUID();

  beforeAll(async () => {
    const board = await seedCompanyWithBoardAccess(ctx.db, "Attachment upload");
    const foreign = await seedCompanyWithBoardAccess(ctx.db, "Foreign attachment upload");
    companyId = board.companyId;
    await ctx.db.insert(authUsers).values({
      id: foreign.userId, name: "Conversation owner", email: `${foreign.userId}@example.test`,
      createdAt: new Date(), updatedAt: new Date(),
    });
    const [agent] = await ctx.db.insert(agents).values({ companyId, name: "Chat", role: "engineer", adapterType: "process" }).returning();
    await ctx.db.insert(issues).values([
      { id: issueId, companyId, issueNumber: 1, title: "Ordinary upload" },
      { id: foreignIssueId, companyId: foreign.companyId, issueNumber: 1, title: "Foreign upload" },
      {
        id: conversationId, companyId, issueNumber: 2, title: "Private conversation",
        assigneeAgentId: agent!.id, conversationAgentId: agent!.id,
        conversationUserId: foreign.userId, conversationState: "waiting", scope: "chat",
      },
    ]);
    storageDir = await mkdtemp(join(tmpdir(), "paperclip-attachment-upload-"));
    const storage = createStorageService(createLocalDiskStorageProvider(storageDir));
    const app = express();
    app.use((req, _res, next) => {
      req.actor = board.actor as Express.Request["actor"];
      next();
    });
    app.use("/api", issueRoutes(ctx.db, storage));
    app.use(errorHandler);
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
  });

  afterAll(async () => {
    if (server) {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  function uploadPath(targetId: string) {
    return `/api/companies/${companyId}/issues/${targetId}/attachments`;
  }

  function startUpload(targetId: string, bytes?: number) {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener address");
    let replied = false;
    const req = httpRequest({
      host: "127.0.0.1", port: address.port, method: "POST", path: uploadPath(targetId),
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        ...(bytes === undefined ? {} : { "Content-Length": header.length + bytes + footer.length }),
      },
      agent: false,
    });
    const outcome = new Promise<{ status: number | undefined; body: unknown } | { error: string | undefined }>((resolve, reject) => {
      req.once("response", async (res) => {
        replied = true;
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of res) chunks.push(chunk);
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) });
        } catch (error) {
          reject(error);
        }
      });
      req.once("error", (error: NodeJS.ErrnoException) => resolve({ error: error.code }));
    });
    req.setTimeout(5_000, () => req.destroy(new Error("Upload test timed out")));
    return { req, outcome, hasResponse: () => replied };
  }

  it.each([
    { kind: "missing issue", target: () => missingId, status: 404, error: "Issue not found" },
    { kind: "foreign issue", target: () => foreignIssueId, status: 422, error: "Issue does not belong to company" },
    { kind: "another user's Chat", target: () => conversationId, status: 403, error: "Only the conversation owner can upload attachments" },
  ])("waits for the full body before rejecting $kind with $status", async ({ target, status, error }) => {
    const { req, outcome, hasResponse } = startUpload(target(), 1024);
    try {
      req.write(header);
      req.write(Buffer.alloc(512, 65));
      await delay(500);
      expect(hasResponse()).toBe(false);
      req.write(Buffer.alloc(512, 65));
      req.end(footer);
      expect(await outcome).toEqual({ status, body: { error } });
    } finally {
      req.destroy();
    }
  });

  it("destroys a denied chunked upload after the cap plus 1 MiB, before end", async () => {
    const { req, outcome, hasResponse } = startUpload(missingId);
    try {
      req.write(header);
      req.write(Buffer.alloc(MAX_ATTACHMENT_BYTES + 1024 * 1024 - Buffer.byteLength(header) + 1));
      expect(await outcome).toEqual({ error: "ECONNRESET" });
      expect(hasResponse()).toBe(false);
    } finally {
      req.destroy();
    }
  });

  it("stores a file at the inclusive limit and keeps it readable after rejecting limit plus one", async () => {
    const upload = (bytes: number) => request(server).post(uploadPath(issueId))
      .attach("file", Buffer.alloc(bytes, 65), "report.txt");
    const saved = await upload(MAX_ATTACHMENT_BYTES).expect(201);
    expect(saved.body.byteSize).toBe(MAX_ATTACHMENT_BYTES);
    const refused = await upload(MAX_ATTACHMENT_BYTES + 1).expect(422);
    expect(refused.body).toMatchObject({
      error: "Attachment is larger than the 50 MB limit",
      message: "Attachment is larger than the 50 MB limit. File size: at least 52428801 bytes.",
      details: { maxBytes: MAX_ATTACHMENT_BYTES },
    });
    const rows = await ctx.db.select({
      id: issueAttachments.id, byteSize: assets.byteSize, objectKey: assets.objectKey,
    }).from(issueAttachments)
      .innerJoin(assets, eq(assets.id, issueAttachments.assetId))
      .where(eq(issueAttachments.issueId, issueId));
    expect(rows.map(({ id, byteSize }) => ({ id, byteSize }))).toEqual([
      { id: saved.body.id, byteSize: MAX_ATTACHMENT_BYTES },
    ]);
    const store = createStorageService(createLocalDiskStorageProvider(storageDir));
    const content = await store.getObject(companyId, rows[0]!.objectKey);
    let total = 0;
    for await (const chunk of content.stream) total += Buffer.byteLength(chunk);
    expect(total).toBe(MAX_ATTACHMENT_BYTES);
  });
});
