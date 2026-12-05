import { createRequestDatabaseTiming, withRequestDatabaseTiming, requestDatabaseTimingSnapshot } from "@paperclipai/db";
import { requestSegments, type AttentionPhase } from "../services/request-timing.js";
import type { RequestHandler, Response } from "express";

// Adds `paperclip_api;dur=<ms>` to every API response: the server time from
// request arrival until headers are written, including admission waits. Browser
// resource timing exposes it, so page-load investigations can tell server time
// from network and queueing time without traces. Route-specific phases (for
// example `paperclip_issue`) are preserved; this entry is appended after them.
// The header carries only durations and a query count, never request or tenant data.
export const API_SERVER_TIMING_METRIC = "paperclip_api";

export function apiServerTiming(): RequestHandler {
  return (_req, res, next) => {
    const start = performance.now();
    const database = createRequestDatabaseTiming();
    const segments = new Map<AttentionPhase, number>();
    const close = () => { database.closed = true; };
    res.once("finish", close);
    res.once("close", close);
    const writeHead = res.writeHead as (...args: unknown[]) => Response;
    res.writeHead = function writeHeadWithServerTiming(this: Response, ...args: unknown[]) {
      if (!this.headersSent) {
        const elapsed = performance.now() - start;
        const db = requestDatabaseTimingSnapshot(database);
        appendServerTiming(this, [
          `${API_SERVER_TIMING_METRIC};dur=${elapsed.toFixed(1)}`,
          `handler;dur=${elapsed.toFixed(1)}`,
          `db;dur=${db.queryMs.toFixed(1)}`,
          `db_active;dur=${db.activeMs.toFixed(1)}`,
          `db_queries;desc="${db.queryCount}"`,
          ...[...segments].map(([phase, ms]) => `attention_${phase};dur=${ms.toFixed(1)}`),
        ].join(", "));
      }
      return writeHead.apply(this, args);
    } as Response["writeHead"];
    withRequestDatabaseTiming(database, () => requestSegments.run(segments, next));
  };
}

function appendServerTiming(res: Response, entry: string) {
  const existing = res.getHeader("Server-Timing");
  const values = existing === undefined ? [] : Array.isArray(existing) ? existing : [String(existing)];
  res.setHeader("Server-Timing", [...values, entry].join(", "));
}
