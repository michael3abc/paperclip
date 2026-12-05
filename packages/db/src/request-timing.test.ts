import { describe, expect, it, vi } from "vitest";
import { createRequestDatabaseTiming, installRequestQueryTiming, requestDatabaseTimingSnapshot, withRequestDatabaseTiming } from "./request-timing.js";

describe("request query timing", () => {
  it("isolates concurrent requests, preserves lazy execution and unions parallel intervals", async () => {
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const execute = vi.fn(() => waiting);
    const session = { prepareQuery: () => ({ execute }) };
    installRequestQueryTiming(session);
    const a = createRequestDatabaseTiming(), b = createRequestDatabaseTiming();
    try {
      const lazy = session.prepareQuery();
      expect(a.queryCount).toBe(0);
      const first = withRequestDatabaseTiming(a, () => lazy.execute());
      clock = 2;
      const second = withRequestDatabaseTiming(a, () => session.prepareQuery().execute());
      const other = withRequestDatabaseTiming(b, () => session.prepareQuery().execute());
      clock = 10;
      expect(requestDatabaseTimingSnapshot(a).activeMs).toBe(10);
      release();
      await Promise.all([first, second, other]);
      expect(requestDatabaseTimingSnapshot(a)).toEqual({ queryCount: 2, queryMs: 18, activeMs: 10 });
      expect(requestDatabaseTimingSnapshot(b)).toEqual({ queryCount: 1, queryMs: 8, activeMs: 8 });
      a.closed = true;
      await withRequestDatabaseTiming(a, () => session.prepareQuery().execute());
      expect(a.queryCount).toBe(2);
    } finally { now.mockRestore(); }
  });

  it("keeps synchronous failures and unscoped return values intact", () => {
    const error = new Error("query failed");
    const session = { prepareQuery: () => ({ execute: () => { throw error; }, all: () => 42 }) };
    installRequestQueryTiming(session);
    installRequestQueryTiming(session);
    expect(session.prepareQuery().all()).toBe(42);
    const state = createRequestDatabaseTiming();
    expect(() => withRequestDatabaseTiming(state, () => session.prepareQuery().execute())).toThrow(error);
    expect(state.queryCount).toBe(1);
    expect(state.inFlight).toBe(0);
  });
});
