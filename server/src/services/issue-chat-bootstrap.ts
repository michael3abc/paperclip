/**
 * Tasks read at the same time by one chat bootstrap request. Each task already
 * runs its own reads in parallel, so this bounds the database work a single
 * request can start when the database is the bottleneck.
 */
export const ISSUE_CHAT_BOOTSTRAP_TASK_CONCURRENCY = 2;

export async function mapWithConcurrency<T, R>(items: readonly T[], concurrency: number, mapper: (item: T) => Promise<R>) {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await mapper(items[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Resolve task references, keep the readable ones and read each in request
 * order. Missing, foreign and unreadable references are omitted without a
 * trace. The caller owns company scoping, authorization and the per-task
 * payloads, which must match the individual task endpoints. A task named twice
 * (by UUID and by identifier) is read once and returned under each reference.
 */
export async function readIssueChatBootstrapItems<TIssue extends { id: string; companyId: string; identifier: string | null }, TPayload extends object>(input: {
  companyId: string;
  refs: readonly string[];
  resolve: (refs: readonly string[]) => Promise<TIssue[]>;
  filterReadable: (issues: TIssue[]) => Promise<TIssue[]>;
  read: (issues: TIssue[]) => Promise<Map<string, TPayload>>;
}): Promise<Array<{ ref: string } & TPayload>> {
  const rows = await input.resolve(input.refs);
  const byRef = new Map<string, TIssue>();
  for (const issue of rows) {
    if (issue.companyId !== input.companyId) continue;
    byRef.set(issue.id, issue);
    if (issue.identifier) byRef.set(issue.identifier, issue);
  }
  const found = input.refs.flatMap(ref => {
    const issue = byRef.get(ref);
    return issue ? [{ ref, issue }] : [];
  });
  const issuesById = new Map(found.map(({ issue }) => [issue.id, issue]));
  const readable = await input.filterReadable([...issuesById.values()]);
  const payloads = await input.read(readable);
  return found.flatMap(({ ref, issue }) => {
    const payload = payloads.get(issue.id);
    return payload ? [{ ref, ...payload }] : [];
  });
}
