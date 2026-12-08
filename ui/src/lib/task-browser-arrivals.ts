/**
 * Remembers which task-browser arrivals the side panel already acted on, so a
 * session opens its tab once and a takeover request switches to it once. A tab
 * the Owner closed is therefore not reopened for the same session. Only opaque
 * ids are stored (session id, takeover timestamp) — never URLs or tickets.
 */
const MAX_REMEMBERED = 20;
// panel: the task page revealed a closed side panel for this takeover request.
type Handled = { session: string[]; takeover: string[]; panel: string[] };
const memory = new Map<string, Handled>();

function storageKey(accountScope: string, companyId: string, issueId: string) {
  return `paperclip:task-browser-arrivals:v1:${accountScope}:${companyId}:${issueId}`;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function load(key: string): Handled {
  const cached = memory.get(key);
  if (cached) return cached;
  let handled: Handled = { session: [], takeover: [], panel: [] };
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? "null") as Record<string, unknown> | null;
    if (parsed && typeof parsed === "object") handled = { session: strings(parsed.session), takeover: strings(parsed.takeover), panel: strings(parsed.panel) };
  } catch {
    // Storage is an enhancement; the in-memory record still prevents repeats.
  }
  memory.set(key, handled);
  return handled;
}

/** Returns true exactly once per (task, kind, id) — the first caller owns the arrival. */
export function claimTaskBrowserArrival(
  accountScope: string,
  companyId: string,
  issueId: string,
  kind: keyof Handled,
  id: string,
): boolean {
  const key = storageKey(accountScope, companyId, issueId);
  const handled = load(key);
  if (handled[kind].includes(id)) return false;
  handled[kind] = [...handled[kind], id].slice(-MAX_REMEMBERED);
  try {
    window.localStorage.setItem(key, JSON.stringify(handled));
  } catch {
    // See load().
  }
  return true;
}

export function resetTaskBrowserArrivalsForTest() {
  memory.clear();
}
