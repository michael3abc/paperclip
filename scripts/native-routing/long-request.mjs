import http from "node:http";
import https from "node:https";

// Global fetch (undici) aborts any request that waits 300 s for response headers, whatever
// its AbortSignal allows. The production backup endpoint answers only when the dump is done:
// 220-275 s on 2026-12-08..11 and 1,025 s under host memory pressure on 2026-12-12 (651 MB
// gzipped), so that release cutover failed after its backup had started.
export const DATABASE_BACKUP_TIMEOUT_MS = 45 * 60 * 1000;

/**
 * One HTTP request whose only deadline is timeoutMs: no header or body idle timeout, no
 * pooled keep-alive socket and no redirect following. Resolves { status, text } for every
 * HTTP status; the caller decides what a non-2xx status means.
 */
export function requestWithTotalTimeout(url, { method, headers, body }, timeoutMs) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new Error("timeoutMs must be a positive integer");
  const transport = url.protocol === "https:" ? https : url.protocol === "http:" ? http : null;
  if (!transport) throw new Error("Only HTTP(S) URLs are supported");
  const signal = AbortSignal.timeout(timeoutMs);
  return new Promise((resolve, reject) => {
    const fail = error => reject(signal.aborted
      ? new Error(`${method} ${url.pathname}: no complete response within ${timeoutMs / 1000} s`)
      : error);
    const request = transport.request(url, { method, headers, agent: false, signal }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("error", fail);
      response.on("end", () => {
        if (!response.complete) return fail(new Error(`${method} ${url.pathname}: response ended early`));
        resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString("utf8") });
      });
    });
    request.on("error", fail);
    request.end(body);
  });
}
