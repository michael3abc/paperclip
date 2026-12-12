import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, type Page } from "@playwright/test";

const stallTimeoutMs = 2_000;
const responseTimeoutMs = 3_000;
const MiB = 1024 * 1024;
const ui = new URL("../../ui/", import.meta.url);
const clientPath = "/src/api/client.ts";
const issuesPath = "/src/api/issues.ts";
let origin: string;
let stub: Server;
let closeVite: () => Promise<void>;
let stalledRequest: IncomingMessage | undefined;
let incompleteClose = false;
let slowRequest: { bytes: number; tab: string | undefined; tagged: string | undefined; cookie: string | undefined };
let responseBodyReceived = false;

test.beforeAll(async () => {
  const { createServer: createViteServer } = await import(new URL("node_modules/vite/dist/node/index.js", ui).href);
  const vite = await createViteServer({
    configFile: false,
    root: fileURLToPath(ui),
    resolve: { alias: { "@": fileURLToPath(new URL("src", ui)) } },
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { include: ["react", "react/jsx-runtime", "@tanstack/react-query"] },
  });
  closeVite = () => vite.close();
  const limit = await readFile(new URL("../fixtures/issue-attachment-upload-limit.json", import.meta.url), "utf8");
  stub = createServer(async (req, res) => {
    try {
      if (req.url === "/") {
        res.setHeader("Content-Type", "text/html");
        res.setHeader("Set-Cookie", "chat-upload-test=owned; Path=/; SameSite=Strict");
        res.end("<!doctype html><title>Paperclip form upload test</title>");
        return;
      }
      if (req.url === "/api/health/attachment-upload-limit") {
        res.setHeader("Content-Type", "application/json");
        res.end(limit);
        return;
      }
      if (req.url === "/api/stub/stall") {
        stalledRequest = req;
        req.once("close", () => { incompleteClose = !req.complete; });
        return;
      }
      if (req.url === "/api/stub/slow") {
        let bytes = 0;
        let nextPause = MiB;
        for await (const chunk of req) {
          bytes += Buffer.byteLength(chunk);
          if (bytes >= nextPause) {
            nextPause += MiB;
            await delay(110);
          }
        }
        slowRequest = {
          bytes,
          tab: req.headers["x-paperclip-tab-visible"] as string | undefined,
          tagged: req.headers["x-upload-test"] as string | undefined,
          cookie: req.headers.cookie,
        };
        res.writeHead(201, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ created: true, bytes }));
        return;
      }
      if (req.url === "/api/companies/test/issues/gateway/attachments") {
        for await (const _chunk of req) { /* The proxy rejection arrives after the request. */ }
        res.writeHead(413, { "Content-Type": "text/html" });
        res.end("<p>Request Entity Too Large</p>");
        return;
      }
      if (req.url === "/api/stub/no-response") {
        for await (const _chunk of req) { /* Consume the request and leave the response open. */ }
        responseBodyReceived = req.complete;
        return;
      }
      vite.middlewares(req, res);
    } catch (error) {
      res.destroy(error instanceof Error ? error : undefined);
    }
  });
  stub.listen(0, "127.0.0.1");
  await once(stub, "listening");
  const address = stub.address();
  if (!address || typeof address === "string") throw new Error("Missing upload stub address");
  origin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (stub) {
    const closed = once(stub, "close");
    stub.close();
    stub.closeAllConnections();
    await closed;
  }
  await closeVite?.();
});

async function upload(page: Page, path: string, bytes: number) {
  await page.goto(origin);
  return page.evaluate(async ({ clientPath, issuesPath, path, bytes, stallTimeoutMs, responseTimeoutMs }) => {
    const { api } = await import(clientPath) as typeof import("../../ui/src/api/client");
    const file = new File([new Uint8Array(bytes)], "sample.bin");
    const form = new FormData();
    form.append("file", file);
    const progress: number[] = [];
    const started = performance.now();
    let lastProgress = started;
    const options = {
      stallTimeoutMs,
      responseTimeoutMs,
      headers: { "X-Upload-Test": "browser" },
      onProgress: (percent: number) => {
        progress.push(percent);
        lastProgress = performance.now();
      },
    };
    try {
      const result = path === "gateway"
        ? await (await import(issuesPath) as typeof import("../../ui/src/api/issues")).issuesApi.uploadAttachment("test", "gateway", file)
        : await api.postFormWithProgress(`/stub/${path}`, form, options);
      return { result, progress };
    } catch (e) {
      const error = e as { name: string; status: number; message: string; code: string };
      return {
        name: error.name, status: error.status, message: error.message, code: error.code,
        progress, elapsed: Math.round(performance.now() - started),
        sinceProgress: Math.round(performance.now() - lastProgress),
      };
    }
  }, { clientPath, issuesPath, path, bytes, stallTimeoutMs, responseTimeoutMs });
}

test("aborts a stalled upload while the stub is still waiting to read", async ({ page }) => {
  const result = await upload(page, "stall", 32 * MiB);
  expect(result).toMatchObject({ status: 408, code: "attachment_upload_stalled", message: expect.stringContaining("Upload stalled") });
  expect(result.sinceProgress).toBeGreaterThanOrEqual(stallTimeoutMs - 50);
  expect(result.sinceProgress).toBeLessThan(stallTimeoutMs + 850);
  expect(stalledRequest).toBeDefined();
  stalledRequest?.resume();
  await expect.poll(() => incompleteClose).toBe(true);
  console.log("stall", result, { incompleteClose });
});

test("reports increasing percentages, preserves headers and reads the 201 receipt", async ({ page }) => {
  const result = await upload(page, "slow", 10 * MiB);
  expect(result.progress.length).toBeGreaterThan(1);
  expect(result.progress).toEqual([...new Set(result.progress)].sort((a, b) => a - b));
  expect(result.progress.at(-1)).toBe(100);
  expect(slowRequest).toMatchObject({ tagged: "browser", cookie: "chat-upload-test=owned" });
  expect(slowRequest.tab).toBeDefined();
  expect(slowRequest.bytes).toBeGreaterThan(10 * MiB);
  expect(result.result).toEqual({ created: true, bytes: slowRequest.bytes });
  console.log("slow 201", result);
});

test("exposes an HTML gateway rejection as a readable 413 ApiError", async ({ page }) => {
  const result = await upload(page, "gateway", MiB);
  expect(result).toMatchObject({ name: "ApiError", status: 413, message: "File size: 1 MB. This exceeds the upload path's size limit." });
  console.log("gateway 413", result);
});

test("times out waiting for a response after sending 100%", async ({ page }) => {
  const result = await upload(page, "no-response", MiB);
  expect(responseBodyReceived).toBe(true);
  expect(result).toMatchObject({ status: 408, code: "TIMEOUT" });
  expect(result.progress.at(-1)).toBe(100);
  expect(result.sinceProgress).toBeGreaterThanOrEqual(responseTimeoutMs - 50);
  expect(result.sinceProgress).toBeLessThan(responseTimeoutMs + 850);
  console.log("response timeout", result);
});
