/** Owned synthetic fixture only; no production connection, schedulers or agents. */
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { Session } from "node:inspector/promises";
import type { AddressInfo } from "node:net";
import express from "express";
import { createDb, issueComments, startEmbeddedPostgresTestDatabase } from "@paperclipai/db";
import { seedIssueReadVisibilityFixture } from "../src/__tests__/helpers/issue-read-visibility-fixture.js";
import { apiServerTiming } from "../src/middleware/api-server-timing.js";
import { errorHandler } from "../src/middleware/error-handler.js";
import { attentionRoutes } from "../src/routes/attention.js";
import { issueRoutes } from "../src/routes/issues.js";
import type { StorageService } from "../src/storage/types.js";

const output = process.argv[2];
if (!output?.startsWith("/")) throw new Error("Pass an absolute evidence directory");
await mkdir(output, { recursive: true });
const database = await startEmbeddedPostgresTestDatabase("paperclip-hom989-profile-");
const db = createDb(database.connectionString);
const server = createServer();
try {
  const fixture = await seedIssueReadVisibilityFixture(db, { publicCount: 1 });
  const issueId = fixture.publicIds[0]!;
  await db.insert(issueComments).values(Array.from({ length: 500 }, (_, index) => ({
    companyId: fixture.companyId, issueId, authorUserId: fixture.users.owner, authorType: "user",
    body: `Synthetic comment ${index}\n${"profiling fixture text ".repeat(100)}`,
  })));
  const app = express();
  app.use("/api", apiServerTiming());
  app.use((req, _res, next) => { req.actor = fixture.actors["board owner"]; next(); });
  app.use("/api", attentionRoutes(db));
  app.use("/api", issueRoutes(db, {} as StorageService));
  app.use(errorHandler);
  server.on("request", app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const results = [];
  for (const [name, path] of [
    ["issue", `/api/issues/${issueId}`],
    ["comments", `/api/issues/${issueId}/comments`],
    ["attention", `/api/companies/${fixture.companyId}/attention`],
    ["summary", `/api/companies/${fixture.companyId}/attention/summary`],
  ]) {
    const read = async () => {
      const response = await fetch(base + path);
      if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
      const bytes = (await response.arrayBuffer()).byteLength;
      return { bytes, timing: response.headers.get("server-timing") };
    };
    await read(); // warm transforms/caches before sampling
    const session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.setSamplingInterval", { interval: 100 });
    await session.post("Profiler.start");
    const cpu = process.cpuUsage(), start = performance.now();
    const samples = [];
    for (let i = 0; i < 25; i++) samples.push(await read());
    const elapsedMs = performance.now() - start, used = process.cpuUsage(cpu);
    const { profile } = await session.post("Profiler.stop");
    session.disconnect();
    await writeFile(`${output}/${name}.cpuprofile`, JSON.stringify(profile));
    results.push({ name, iterations: samples.length, elapsedMs, cpuMs: (used.user + used.system) / 1000, samples });
  }
  await writeFile(`${output}/routes.json`, JSON.stringify({ syntheticComments: 500, results }, null, 2));
  console.info(JSON.stringify(results.map(({ samples, ...result }) => ({ ...result, first: samples[0] }))));
} finally {
  if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await db.$client.end({ timeout: 1 });
  await database.cleanup();
}
