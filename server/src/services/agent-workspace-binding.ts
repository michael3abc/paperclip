import { mkdir, stat, realpath } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import { agents, chatConversations, issues, type Db } from "@paperclipai/db";
import {
  agentWorkspaceBindingSchema,
  type AgentFixedWorkspaceBinding,
} from "@paperclipai/shared";
import { HttpError } from "../errors.js";
import { resolveDefaultAgentWorkspaceDir } from "../home-paths.js";
import { logger } from "../middleware/logger.js";
import { isPendingExecutionReviewForAgent } from "./issue-execution-policy.js";

export type FixedWorkspaceBinding = AgentFixedWorkspaceBinding;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** A current formal reviewer keeps its configured home; it does not own the worker's task binding. */
export function isFixedMainReview(
  agent: { id: string; adapterType: string; adapterConfig: unknown; runtimeConfig: unknown },
  issue: { projectId?: string | null; assigneeAgentId?: string | null; status?: string; executionState?: unknown } | null,
): boolean {
  const config = record(agent.adapterConfig);
  return issue !== null && agent.adapterType === "ccpocket_bridge" && config.role === "main"
    && record(record(agent.runtimeConfig).workspaceBinding).mode === "fixed"
    && typeof config.projectId === "string" && config.projectId === issue?.projectId
    && issue.assigneeAgentId === agent.id && isPendingExecutionReviewForAgent(issue, agent.id);
}

export function fixedWorkspaceMatchesRun(input: {
  binding: FixedWorkspaceBinding; environment: { driver: string; config: Record<string, unknown> } | null;
  run: { contextSnapshot: unknown; runnerProfileJson: unknown };
}): boolean {
  const context = record(input.run.contextSnapshot);
  const environment = record(context.paperclipEnvironment);
  const native = record(record(input.run.runnerProfileJson).nativeExecutionInput);
  const cwd = environment.remoteCwd ?? record(native.workspace).cwd ?? record(context.paperclipWorkspace).cwd;
  if (typeof cwd !== "string" || path.posix.normalize(cwd).replace(/\/$/, "") !== path.posix.normalize(input.binding.cwd).replace(/\/$/, "")) return false;
  if (environment.driver !== input.environment?.driver) return false;
  if (environment.driver === "local") return true;
  return environment.driver === "ssh" && ["host", "port", "username"].every(key =>
    environment[key] === (input.environment!.config[key] ?? (key === "port" ? 22 : undefined)));
}

/** Only a binding-only revision can reuse the previous configuration fingerprint. */
export function fixedBindingOnlyRevision(before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  const strip = (config: Record<string, unknown>) => {
    const runtime = { ...record(config.runtimeConfig) };
    delete runtime.workspaceBinding;
    return { ...config, runtimeConfig: runtime };
  };
  return isDeepStrictEqual(strip(before), strip(after));
}

/**
 * Liveness-first (Owner 2026-11-13, rule 3): a workspace mismatch never fails a
 * run. It is logged and the run keeps its resolved directory. Returns the reason.
 */
export function workspaceBindingConflict(reason: string, message: string, details?: Record<string, unknown>): string {
  const code = `fixed_workspace_${reason}`;
  logger.warn({ ...details, workspaceValidation: { reason: code } }, `Workspace mismatch ignored: ${message}`);
  return code;
}

function normalizedWorkspacePath(value: string) {
  return path.posix.normalize(value.trim()).replace(/(.)\/$/, "$1");
}

/** The session cwd a CC Pocket agent's adapter always launches in, or null. */
export function bridgeSessionCwd(agent: { adapterType: string; adapterConfig: unknown }): string | null {
  if (agent.adapterType !== "ccpocket_bridge") return null;
  const cwd = record(agent.adapterConfig).cwd;
  return typeof cwd === "string" && cwd.trim() ? cwd.trim() : null;
}

export type BridgeFixedBindingConflict = { reason: "missing" | "cwd_mismatch"; cwd: string; message: string };

/**
 * A CC Pocket agent with an adapter session cwd always runs there, so the
 * server must treat that directory as a fixed placement. runtimeConfig.workspaceBinding
 * is the single authority the server reads; it must exist and name the same
 * directory.
 */
export function bridgeFixedBindingConflict(agent: {
  adapterType: string; adapterConfig: unknown; runtimeConfig: unknown;
}): BridgeFixedBindingConflict | null {
  const cwd = bridgeSessionCwd(agent);
  if (!cwd) return null;
  const binding = record(record(agent.runtimeConfig).workspaceBinding);
  if (binding.mode !== "fixed" || typeof binding.cwd !== "string") {
    return { reason: "missing", cwd, message: `This CC Pocket agent always runs in ${cwd}; register the same directory as runtimeConfig.workspaceBinding {mode: "fixed", cwd} before saving.` };
  }
  if (normalizedWorkspacePath(binding.cwd) !== normalizedWorkspacePath(cwd)) {
    return { reason: "cwd_mismatch", cwd, message: `The adapter session cwd ${cwd} differs from the fixed working directory ${binding.cwd}; both must name the same directory.` };
  }
  return null;
}

/** Read-only startup audit: every non-terminated CC Pocket agent whose session cwd lacks its binding. */
export async function auditBridgeFixedBindings(db: Db) {
  const rows = await db.select({ id: agents.id, companyId: agents.companyId, name: agents.name, adapterType: agents.adapterType,
    adapterConfig: agents.adapterConfig, runtimeConfig: agents.runtimeConfig }).from(agents)
    .where(and(eq(agents.adapterType, "ccpocket_bridge"), sql`${agents.status} <> 'terminated'`));
  return rows.flatMap(row => {
    const conflict = bridgeFixedBindingConflict(row);
    return conflict ? [{ agentId: row.id, companyId: row.companyId, name: row.name, reason: conflict.reason, cwd: conflict.cwd }] : [];
  });
}

/**
 * The strategies that actually shape a fixed run. A project's workspaceStrategy
 * is its implementation workers' default: buildExecutionWorkspaceAdapterConfig
 * applies it only for isolated/branch modes or a storage provider, and then
 * mergedConfig already carries it. An unused worker default must not reject a
 * main agent's fixed directory; an explicit task or environment strategy still does.
 */
export function appliedFixedWorkspaceStrategies(input: {
  mode: string; mergedConfig: Record<string, unknown>; configSnapshot: unknown;
  projectPolicy: { workspaceStrategy?: unknown; storageProviderPluginId?: unknown } | null | undefined;
  issueStrategy: unknown; environmentStrategy: unknown;
}): unknown[] {
  const projectApplies = ["isolated_workspace", "operator_branch"].includes(input.mode)
    || Boolean(input.projectPolicy?.storageProviderPluginId);
  return [input.mergedConfig, input.mergedConfig.workspaceStrategy, input.configSnapshot,
    ...(projectApplies ? [input.projectPolicy?.workspaceStrategy] : []), input.issueStrategy, input.environmentStrategy];
}

/**
 * The directory for controller-local setup (Git context discovery, launchers).
 * A remote-host fixed directory exists only on its registered host, so
 * controller probes use the agent's controller home instead.
 */
export function controllerLocalCwd(binding: FixedWorkspaceBinding | null | undefined, cwd: string, agentId: string): string {
  return binding?.hostId ? resolveDefaultAgentWorkspaceDir(agentId) : cwd;
}

/** Read the fixed working directory. Retired PM settings are refused explicitly. */
export function readWorkspaceBinding(runtimeConfig: Record<string, unknown> | undefined): FixedWorkspaceBinding | null {
  if (runtimeConfig && Object.prototype.hasOwnProperty.call(runtimeConfig, "pmInstructionLayout")) {
    throw new HttpError(422, "PM instruction layouts are no longer supported", { code: "legacy_pm_removed" });
  }
  if (runtimeConfig?.workspaceBinding === undefined) return null;
  if (record(runtimeConfig.workspaceBinding).mode === "project_pm") {
    throw new HttpError(422, "project_pm workspace bindings are no longer supported", { code: "legacy_pm_removed" });
  }
  const parsed = agentWorkspaceBindingSchema.safeParse(runtimeConfig.workspaceBinding);
  if (!parsed.success) {
    workspaceBindingConflict("invalid", "Fixed working directory must be an absolute path with mode=fixed.");
    return null;
  }
  return parsed.data;
}

/** Durable source evidence, independent of caller-provided wake or conversation flags. */
export async function isExternalWorkspaceTask(db: Db, companyId: string, issueId: string | null): Promise<boolean> {
  if (!issueId) return false;
  const [issue] = await db.select({
    external: sql<boolean>`${issues.originKind} = 'chat_channel' or exists (
      select 1 from ${chatConversations} c where c.issue_id = ${issues.id} and c.company_id = ${companyId}
    )`,
  }).from(issues).where(and(eq(issues.id, issueId), eq(issues.companyId, companyId))).limit(1);
  if (!issue) {
    workspaceBindingConflict("issue_unavailable", "Fixed workspace task is unavailable in this company.", { issueId });
    return false;
  }
  return issue.external;
}

/**
 * Report isolation and provisioning mismatches of a fixed directory. Advisory
 * only: each mismatch is logged and the fixed directory is still used.
 */
export function assertFixedWorkspacePolicy(input: {
  binding: FixedWorkspaceBinding; environment: { driver: string; config: Record<string, unknown> } | null;
  trustPreset: string; mode: string; external: boolean; isDot: boolean; strategies: unknown[];
}): string[] {
  const mismatches: string[] = [];
  const note = (reason: string, message: string) =>
    mismatches.push(workspaceBindingConflict(reason, message, { cwd: input.binding.cwd }));
  if (input.trustPreset === "low_trust_review" || input.external) {
    note("isolation_required", "External chat and low-trust tasks prefer isolation over an agent's fixed working directory.");
  }
  if (["isolated_workspace", "operator_branch"].includes(input.mode)) {
    note("policy_conflict", "This task requests an isolated workspace or branch, conflicting with the fixed working directory.");
  }
  const environment = input.environment;
  if (input.isDot || !environment || !["local", "ssh"].includes(environment.driver)) {
    note("environment_conflict", "The selected environment does not support fixed in-place execution.");
  }
  if (input.binding.hostId && environment && environment.driver !== "local") {
    note("environment_conflict", "A remote-host fixed directory is reached through the CC Pocket host; select the local environment.");
  }
  if (environment?.driver === "ssh" && (environment.config.workspaceMode !== "in_place" || environment.config.remoteWorkspacePath !== input.binding.cwd)) {
    note("environment_conflict", "SSH fixed execution expects in_place mode and the exact configured remote workspace path.");
  }
  for (const value of input.strategies) {
    if (!value || typeof value !== "object") continue;
    const strategy = value as Record<string, unknown>;
    if ((strategy.type && strategy.type !== "project_primary") ||
        ["provisionCommand", "runtimeProvisionCommand", "teardownCommand", "cleanupCommand"].some(key => strategy[key])) {
      note("provisioning_conflict", "Fixed working directories do not use workspace provisioning, cleanup or worktree strategies.");
      break;
    }
  }
  return mismatches;
}

/** Advisory: a project directory that differs from the fixed directory is logged only. */
export function assertFixedProjectWorkspace(binding: FixedWorkspaceBinding, workspace: { cwd: string | null; sourceType?: string | null } | null, configured: boolean): string[] {
  const mismatches: string[] = [];
  if (configured && (!workspace?.cwd || path.posix.normalize(workspace.cwd).replace(/\/$/, "") !== path.posix.normalize(binding.cwd).replace(/\/$/, ""))) {
    mismatches.push(workspaceBindingConflict("project_conflict", "The selected project's working directory differs from the agent's fixed working directory.",
      { cwd: binding.cwd, projectCwd: workspace?.cwd ?? null }));
  }
  if (binding.hostId && configured && workspace?.sourceType !== "remote_managed") {
    mismatches.push(workspaceBindingConflict("project_conflict", "A remote-host fixed directory expects the project's remote-managed source.", { cwd: binding.cwd }));
  }
  return mismatches;
}

/**
 * A remote-host fixed directory is never inspected on the controller; the CC
 * Pocket host creates it. Adapter, host and path-shape mismatches are logged only.
 */
export function assertRemoteFixedBinding(binding: FixedWorkspaceBinding, agent: { adapterType: string; adapterConfig: unknown }): string[] {
  if (!binding.hostId) return [];
  const mismatches: string[] = [];
  if (agent.adapterType !== "ccpocket_bridge") mismatches.push(workspaceBindingConflict("environment_conflict", "Remote-host fixed directories require the CC Pocket adapter.", { cwd: binding.cwd }));
  if (record(agent.adapterConfig).hostId !== binding.hostId) mismatches.push(workspaceBindingConflict("environment_conflict", "The agent's CC Pocket host differs from its fixed directory's host.", { cwd: binding.cwd }));
  if (path.posix.normalize(binding.cwd) !== binding.cwd || binding.cwd.endsWith("/")) mismatches.push(workspaceBindingConflict("path_alias", "The remote working directory is not canonical.", { cwd: binding.cwd }));
  return mismatches;
}

/**
 * Create the fixed local directory when missing (`mkdir -p`). Returns false only
 * when it cannot be used (for example the path is a file); the caller then falls
 * back to the next directory. A symbolic alias is logged and still used.
 */
export async function ensureFixedLocalDirectory(binding: FixedWorkspaceBinding): Promise<boolean> {
  if (!path.isAbsolute(binding.cwd)) {
    workspaceBindingConflict("path_unavailable", "The fixed working directory is not an absolute path.", { cwd: binding.cwd });
    return false;
  }
  try {
    await mkdir(binding.cwd, { recursive: true });
    if (!(await stat(binding.cwd)).isDirectory()) throw new Error("not a directory");
    if (await realpath(binding.cwd) !== path.resolve(binding.cwd)) {
      workspaceBindingConflict("path_alias", "The fixed working directory is a symbolic path alias.", { cwd: binding.cwd });
    }
    return true;
  } catch (error) {
    workspaceBindingConflict("path_unavailable", "The fixed working directory could not be created or is not a directory.",
      { cwd: binding.cwd, err: error });
    return false;
  }
}
