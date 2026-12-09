import { preserveMainWorkersPermission } from "./agent-main-workers-permission.js";
import { isDeepStrictEqual } from "node:util";
import { forbidden } from "../errors.js";
import { preserveFixedWorkspacePermission } from "./agent-fixed-workspace-permission.js";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const message = "Use PATCH /api/agents/:id/interaction-permissions to change interaction permissions";

export function preserveAgentInteractionPermissions(
  existing: unknown,
  incoming: unknown,
  options?: { allowFixedWorkspaceGrantChange?: boolean; allowMainWorkersGrantChange?: boolean },
): Record<string, unknown> {
  const previous = record(existing);
  const next = preserveMainWorkersPermission(existing,
    preserveFixedWorkspacePermission(existing, record(incoming), { allowGrantChange: options?.allowFixedWorkspaceGrantChange }),
    options?.allowMainWorkersGrantChange);
  if (Object.hasOwn(next, "interactions") && !isDeepStrictEqual(next.interactions, previous.interactions)) {
    throw forbidden(message, { code: "agent_interaction_permissions_separate_endpoint" });
  }
  if (Object.hasOwn(previous, "interactions")) next.interactions = previous.interactions;
  else delete next.interactions;
  return next;
}

export function assertNoInitialAgentInteractionPermissions(permissions: unknown) {
  if (Object.hasOwn(record(permissions), "interactions")) {
    throw forbidden(message, { code: "agent_interaction_permissions_separate_endpoint" });
  }
}
