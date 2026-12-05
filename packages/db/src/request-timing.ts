import { AsyncLocalStorage } from "node:async_hooks";

/** Local, content-free request accounting. No SQL text, parameters or row data. */
export type RequestDatabaseTiming = { queryCount: number; queryMs: number; activeMs: number; inFlight: number; activeSince: number; closed: boolean };
const timing = new AsyncLocalStorage<RequestDatabaseTiming>();

export function createRequestDatabaseTiming(): RequestDatabaseTiming {
  return { queryCount: 0, queryMs: 0, activeMs: 0, inFlight: 0, activeSince: 0, closed: false };
}
export function withRequestDatabaseTiming<T>(state: RequestDatabaseTiming, action: () => T): T {
  return timing.run(state, action);
}

// Sum query elapsed times separately from the union of their intervals. Neither
// measures CPU: both include pool/IO waits, driver decoding and ORM row mapping.
export function requestDatabaseTimingSnapshot(state: RequestDatabaseTiming) {
  return { queryCount: state.queryCount, queryMs: state.queryMs,
    activeMs: state.activeMs + (state.inFlight ? performance.now() - state.activeSince : 0) };
}

type Method = (this: unknown, ...args: unknown[]) => unknown;
type Session = { prepareQuery: Method };
const installed = new WeakSet<object>();

/** Install at Drizzle's execution boundary; lazy/prepared queries count on use. */
export function installRequestQueryTiming(session: object): void {
  if (installed.has(session)) return;
  installed.add(session);
  const target = session as Session;
  const prepare = target.prepareQuery;
  target.prepareQuery = function (...args) {
    const query = Reflect.apply(prepare, this, args) as Record<string, Method>;
    for (const method of ["execute", "all"]) {
      const execute = query[method];
      if (typeof execute !== "function") continue;
      query[method] = function (...values) {
        const state = timing.getStore();
        if (!state || state.closed) return Reflect.apply(execute, this, values);
        const start = performance.now();
        state.queryCount++;
        if (state.inFlight++ === 0) state.activeSince = start;
        const finish = () => {
          const end = performance.now();
          state.queryMs += end - start;
          if (--state.inFlight === 0) state.activeMs += end - state.activeSince;
        };
        try {
          return Promise.resolve(Reflect.apply(execute, this, values)).then(
            value => { finish(); return value; }, error => { finish(); throw error; },
          );
        } catch (error) { finish(); throw error; }
      };
    }
    return query;
  };
}
