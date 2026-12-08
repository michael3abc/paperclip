import { forbidden } from "../errors.js";

/** HOM-1109: board-only, default-off grant; ordinary writes retain its saved value. */
export const MAIN_WORKERS_PERMISSION_KEY = "canConfigureMainWorkers";
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function holdsMainWorkersPermission(permissions: unknown): boolean {
  return record(permissions)[MAIN_WORKERS_PERMISSION_KEY] === true;
}

export function preserveMainWorkersPermission(existing: unknown, incoming: Record<string, unknown>, allowGrantChange = false) {
  const previous = record(existing), next = { ...incoming };
  if (Object.hasOwn(next, MAIN_WORKERS_PERMISSION_KEY)) {
    const requested = next[MAIN_WORKERS_PERMISSION_KEY] === true;
    if (requested !== holdsMainWorkersPermission(previous) && !allowGrantChange) {
      throw forbidden("Only the board can change whether an agent may configure main workers.", {
        code: "agent_main_workers_permission_board_only",
      });
    }
    next[MAIN_WORKERS_PERMISSION_KEY] = requested;
  } else if (Object.hasOwn(previous, MAIN_WORKERS_PERMISSION_KEY)) {
    next[MAIN_WORKERS_PERMISSION_KEY] = holdsMainWorkersPermission(previous);
  }
  return next;
}

export function withoutInitialMainWorkersPermission<T>(permissions: T): T {
  const next = record(permissions);
  if (!Object.hasOwn(next, MAIN_WORKERS_PERMISSION_KEY)) return permissions;
  const { [MAIN_WORKERS_PERMISSION_KEY]: _dropped, ...rest } = next;
  return rest as T;
}
