import type { Db } from "@paperclipai/db";

export type ProbedStatement = { sql: string; params: unknown[]; ms: number; rows: number; inTransaction: boolean };

type Unsafe = (...args: unknown[]) => PromiseLike<{ length: number }>;
type Handle = { unsafe?: Unsafe; begin?: (...args: unknown[]) => unknown };

/**
 * HOM-1560: records every statement (text, parameters, wall time, row count)
 * that a Db client sends while `run` executes, so a measurement can replay the
 * slowest ones under EXPLAIN. Statements inside a transaction are recorded too:
 * the transaction handle that `begin` passes to its callback is wrapped the
 * same way as the client.
 */
export function probeStatements(db: Db) {
  const client = db.$client as unknown as Handle;
  const originalUnsafe = client.unsafe!;
  const originalBegin = client.begin;
  let log: ProbedStatement[] | null = null;
  const record = (unsafe: Unsafe, inTransaction: boolean): Unsafe => function (this: unknown, ...args: unknown[]) {
    const started = performance.now();
    const pending = Reflect.apply(unsafe, this, args) as PromiseLike<{ length: number }>;
    const entry: ProbedStatement = { sql: String(args[0]), params: Array.isArray(args[1]) ? args[1] : [], ms: 0, rows: 0, inTransaction };
    log?.push(entry);
    pending.then((result) => { entry.ms = performance.now() - started; entry.rows = result.length; }, () => { entry.ms = performance.now() - started; });
    return pending;
  };
  client.unsafe = record(originalUnsafe, false);
  if (originalBegin) {
    client.begin = function (this: unknown, ...args: unknown[]) {
      const wrapped = args.map((arg) => typeof arg !== "function" ? arg : function (this: unknown, ...inner: unknown[]) {
        const handle = inner[0] as Handle | undefined;
        if (handle && typeof handle.unsafe === "function") handle.unsafe = record(handle.unsafe, true);
        return Reflect.apply(arg, this, inner);
      });
      return Reflect.apply(originalBegin, this, wrapped);
    };
  }
  return {
    async record<T>(run: () => Promise<T>): Promise<{ value: T; ms: number; statements: ProbedStatement[] }> {
      log = [];
      const started = performance.now();
      try {
        const value = await run();
        return { value, ms: performance.now() - started, statements: log };
      } finally {
        log = null;
      }
    },
    async explain(statement: ProbedStatement, options = "analyze, buffers, settings"): Promise<string> {
      const rows = await originalUnsafe.call(client, `explain (${options}) ${statement.sql}`, statement.params as never) as unknown as Array<Record<string, string>>;
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    },
    restore: () => { client.unsafe = originalUnsafe; if (originalBegin) client.begin = originalBegin; },
  };
}
