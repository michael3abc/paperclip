import { bridgeWorkerSupportsHost, resolveBridgeWorkerRoute } from "./bridge-worker-routing.js";
import { aiConnectionBindingSchema } from "@paperclipai/shared";
import { pmWorkerModels } from "./pm-worker-catalog.js";
import { mainAgentDispatchScope, workerPolicyLayout, type MainAgentDispatchScope } from "./main-agent-workers.js";
import { isDeepStrictEqual } from "node:util";
import { agentHost, DEFAULT_BRIDGE_HOST, isPmWorkerAgent, projectSourceHost, workerSelectionOverrides, workerPermissionChoices, validateWorkerChoices } from "./pm-worker-options.js";
import { pmWorkerManagedBlock, renderPmWorkerPolicy } from "@paperclipai/shared";
import { and, eq } from "drizzle-orm";
import { agents, projectWorkspaces, executionWorkspaces, type Db } from "@paperclipai/db";
import { z } from "zod";
import { conflict, forbidden, unprocessable } from "../errors.js";
import { issueExecutionPolicySchema, taskWorkspaceSelectionSchema, readMainManagedWorktree } from "@paperclipai/shared";
import { resolveCooperativeTaskWorkspace } from "./cooperative-task-workspace.js";
import type { AuthorizationActor } from "./authorization.js";
import { executionWorkspaceService } from "./execution-workspaces.js";
import { logger } from "../middleware/logger.js";

export function assertMainWorkerSelection(scope: MainAgentDispatchScope, agentId: unknown, overrides: unknown) {
  const input = z.object({ aiConnection: aiConnectionBindingSchema.optional(), workerSelectionId: z.string().uuid().optional(), adapterConfig: z.record(z.string(), z.unknown()).optional() }).strict().safeParse(overrides ?? {});
  if (!input.success) throw forbidden("Choose a worker selection; arbitrary task overrides are not allowed", { code: "PM_MODEL_DENIED" });
  const choices = scope.delegation.workers.flatMap(worker => worker.selections.map(choice => ({ worker, choice })));
  const selected = input.data.workerSelectionId
    ? choices.find(item => item.choice.id === input.data.workerSelectionId)
    : input.data.adapterConfig
      ? choices.find(item => item.worker.agentId === agentId && isDeepStrictEqual(workerSelectionOverrides(item.worker.harness, item.choice), input.data.adapterConfig))
      : choices.find(item => item.choice.id === (scope.delegation as import("@paperclipai/shared").PmWorkerPolicy).defaultSelectionId);
  if (!selected || (agentId != null && agentId !== selected.worker.agentId)) throw forbidden("Select an authorized shared worker", { code: "PM_WORKER_DENIED" });
  const adapterConfig = workerSelectionOverrides(selected.worker.harness, selected.choice);
  if (input.data.adapterConfig && !isDeepStrictEqual(adapterConfig, input.data.adapterConfig)) throw forbidden("Task overrides differ from the selected worker policy", { code: "PM_MODEL_DENIED" });
  if (input.data.aiConnection && !isDeepStrictEqual(input.data.aiConnection, selected.choice.aiConnection)) throw forbidden("Task connection differs from the Owner-selected worker option", { code: "PM_MODEL_DENIED" });
  return { adapterConfig, workerSelectionId: selected.choice.id, ...(selected.choice.aiConnection ? { aiConnection: selected.choice.aiConnection } : {}) };
}

export async function assertMainDispatch(db: Db, scope: MainAgentDispatchScope, input: {
  projectId?: unknown; assigneeAgentId?: unknown; assigneeUserId?: unknown; assigneeAdapterOverrides?: unknown;
  executionWorkspaceSettings?: unknown; executionWorkspacePreference?: unknown; workspaceSelection?: unknown;
  parentId?: string | null; executionPolicy?: unknown;
}, options: { existingTask?: boolean; actor?: AuthorizationActor } = {}) {
  if (!options.existingTask && scope.delegation?.version !== 2) throw unprocessable("Configure main worker settings before new dispatch; historical worker lists are not a dispatch fallback", { code: "PM_WORKER_MIGRATION_REQUIRED" });
  if (input.projectId !== scope.projectId || input.assigneeUserId != null) throw forbidden("Main execution tasks must remain in their project and use a shared worker", { code: "PM_DISPATCH_DENIED" });
  if (!options.existingTask) await assertMainDispatchWorkspace(db, scope, input);
  const overrides = assertMainWorkerSelection(scope, input.assigneeAgentId, input.assigneeAdapterOverrides);
  const [owner] = await db.select().from(agents).where(and(eq(agents.id, scope.agentId), eq(agents.companyId, scope.companyId)));
  if (!owner) throw forbidden("Dispatch owner is unavailable");
  const currentScope = mainAgentDispatchScope(owner);
  if (!currentScope || currentScope.projectId !== scope.projectId) throw forbidden(
    "The dispatch owner's project binding changed; read current settings before dispatch", { code: "PM_PROJECT_DENIED" });
  if (scope.delegation?.version === 2) {
    const { agentInstructionsService } = await import("./agent-instructions.js");
    if (!isDeepStrictEqual(owner.runtimeConfig?.pmDelegation, scope.delegation)) throw forbidden("Main worker policy changed; read current settings before dispatch");
    const layout = workerPolicyLayout(owner);
    const document = await agentInstructionsService(db).readFile(owner, layout.workerDocumentPath);
    if (pmWorkerManagedBlock(document.content ?? "") !== renderPmWorkerPolicy(scope.delegation, layout.version)) throw unprocessable(`${layout.workerDocumentPath} and worker policy are out of sync; save the policy before dispatch`, { code: "PM_WORKER_DOCUMENT_OUT_OF_SYNC" });
    const selected = scope.delegation.workers.find(worker => worker.selections.some(choice => choice.id === (overrides as { workerSelectionId?: string }).workerSelectionId))!;
    input.assigneeAgentId = selected.agentId;
    input.assigneeAdapterOverrides = overrides;
  }

  let sourceHost: string | null | undefined;
  let selectedWorkspaceMode: string | undefined;
  if (input.workspaceSelection != null) {
    const selected = taskWorkspaceSelectionSchema.parse(input.workspaceSelection);
    if (selected.kind === "configured_source") {
      const [source] = await db.select({ projectId: projectWorkspaces.projectId, metadata: projectWorkspaces.metadata, sourceType: projectWorkspaces.sourceType }).from(projectWorkspaces)
        .where(and(eq(projectWorkspaces.id, selected.projectWorkspaceId), eq(projectWorkspaces.companyId, scope.companyId))).limit(1);
      if (source?.projectId !== scope.projectId) throw forbidden("Workspace source is outside this main agent's project", { code: "PM_PROJECT_DENIED" });
      if (selected.mode === "shared" && source.metadata?.usage === "production") throw unprocessable(
        "This source serves production. Select the project's fixed development checkout.", { code: "PM_DEVELOPMENT_SOURCE_REQUIRED" });
      sourceHost = projectSourceHost(source);
    } else if (selected.kind === "existing") {
      const [workspace] = await db.select().from(executionWorkspaces)
        .where(and(eq(executionWorkspaces.id, selected.workspaceId), eq(executionWorkspaces.companyId, scope.companyId))).limit(1);
      if (workspace?.projectId !== scope.projectId) throw forbidden("Workspace is outside this main agent's project", { code: "PM_PROJECT_DENIED" });
      // Liveness-first (rule 3): registration is not required to dispatch; mismatches are logged only.
      const managed = readMainManagedWorktree(workspace.metadata);
      if (!managed) warnMainWorkspace(scope, workspace.id, "configuration_required", "the selected Git directory is not registered by the project main");
      const [source] = workspace.projectWorkspaceId ? await db.select().from(projectWorkspaces).where(and(
        eq(projectWorkspaces.id, workspace.projectWorkspaceId), eq(projectWorkspaces.companyId, scope.companyId),
        eq(projectWorkspaces.projectId, scope.projectId),
      )).limit(1) : [];
      sourceHost = managed ? (managed.hostId === null ? DEFAULT_BRIDGE_HOST : managed.hostId) : source ? projectSourceHost(source) : undefined;
      if (managed && (!source || !sourceHost || projectSourceHost(source) !== sourceHost)) warnMainWorkspace(scope, workspace.id,
        "PM_WORKER_HOST_MISMATCH", "the registered workspace host differs from its source; using the registered host");
      if (source?.metadata?.usage === "production" && (workspace.cwd === source.cwd || workspace.cwd === managed?.sourceCwd)) {
        throw unprocessable("This directory serves production. Select a registered development worktree.", { code: "PM_DEVELOPMENT_SOURCE_REQUIRED" });
      }
      selectedWorkspaceMode = workspace.mode;
      // Defaults and explicit selections retain source/retained-task privacy and trust checks.
      await executionWorkspaceService(db).validateSelection({ companyId: scope.companyId,
        actor: options.actor ?? { type: "agent", agentId: scope.agentId, companyId: scope.companyId }, selection: selected,
        projectId: scope.projectId, assigneeAgentId: String(input.assigneeAgentId),
        taskCreation: { projectId: scope.projectId, parentIssueId: input.parentId,
          assigneeAgentId: String(input.assigneeAgentId), executionPolicy: input.executionPolicy },
      });
    }
  }
  const [worker] = await db.select().from(agents).where(and(eq(agents.id, String(input.assigneeAgentId)), eq(agents.companyId, scope.companyId))).limit(1);
  if (!worker || !isPmWorkerAgent(worker) || !(worker.runtimeConfig?.requireTaskWorktree === true || worker.runtimeConfig?.requireProjectWorkspace === true)
    || ["paused", "terminated", "pending_approval"].includes(worker.status)) {
    throw forbidden("The selected shared worker is unavailable; inspect its recorded status", { code: "PM_WORKER_UNAVAILABLE" });
  }
  // A Bridge worker runs on its own host and can only open a source that lives on that host.
  const workerHost = resolveBridgeWorkerRoute(worker, overrides)?.hostId ?? agentHost(worker);
  if (!bridgeWorkerSupportsHost(worker, workerHost) || workerHost !== agentHost(owner) || (sourceHost !== undefined && sourceHost !== workerHost)) {
    throw unprocessable("The selected worker runs on a different host than this task's configured source; choose a worker on the source's host.",
      { code: "PM_WORKER_HOST_MISMATCH", workerHost, sourceHost: sourceHost ?? null });
  }
  if (worker.runtimeConfig?.requireTaskWorktree === true && (selectedWorkspaceMode === "shared_workspace" || (input.workspaceSelection as { mode?: string })?.mode === "shared")) {
    // Liveness-first (rule 3): a shared/isolated mismatch is logged; the worker runs in the selected directory.
    warnMainWorkspace(scope, null, "PM_WORKER_WORKSPACE_POLICY_CONFLICT", "the worker prefers isolated worktrees but a shared directory was selected");
  }
  if (scope.delegation?.version === 2) {
    const group = scope.delegation.workers.find(item => item.agentId === worker.id)!;
    const choice = group.selections.find(item => item.id === (overrides as { workerSelectionId?: string }).workerSelectionId)!;

    const parsedBinding = aiConnectionBindingSchema.safeParse(worker.runtimeConfig?.aiConnection).data;
    validateWorkerChoices({ version: 2, defaultSelectionId: choice.id, workers: [{ ...group, selections: [choice] }] }, [{
      agentId: worker.id, name: worker.name, harness: group.harness,
      permissions: workerPermissionChoices(worker.adapterConfig ?? {}, worker.adapterType), defaultAiConnection: parsedBinding?.mode === "responsible_user" ? undefined : parsedBinding, models: await pmWorkerModels(db, worker, choice.aiConnection, workerHost),
    }]);
    if (group.harness !== worker.adapterType || !workerPermissionChoices(worker.adapterConfig ?? {}, worker.adapterType).includes(choice.permission)) {
      throw forbidden("Shared worker harness or permission support changed; review its worker settings");
    }
  }
  return { assigneeAgentId: String(input.assigneeAgentId), assigneeAdapterOverrides: overrides };
}

/**
 * Use the same placement contract as task creation. Liveness-first (rule 3):
 * a configured source or task directory is accepted (task creation validates
 * it), and without a usable worktree the task runs in the project default
 * directory. Explicitly contradictory settings are still refused.
 */
export async function assertMainDispatchWorkspace(db: Db, scope: MainAgentDispatchScope, input: {
  workspaceSelection?: unknown; executionWorkspaceSettings?: unknown; executionWorkspacePreference?: unknown;
}) {
  const settings = input.executionWorkspaceSettings as Record<string, unknown> | null | undefined;
  if (settings && Object.keys(settings).some(key => !["sessionOnly", "mode", "sharedWorkspaceConcurrency"].includes(key))) {
    throw forbidden("Main dispatch cannot change runtime, environment or network grants", { code: "PM_WORKSPACE_POLICY_DENIED" });
  }
  const selected = input.workspaceSelection == null ? null : taskWorkspaceSelectionSchema.parse(input.workspaceSelection);
  if ((selected?.kind === "session_only" && settings?.sessionOnly === false)
    || (selected && selected.kind !== "session_only" && settings?.sessionOnly === true)) {
    throw conflict("session_only_workspace_conflict", { code: "session_only_workspace_conflict" });
  }
  if (selected?.kind === "configured_source" || selected?.kind === "task_directory") {
    // Cooperative admission owns concurrency; legacy per-task writer settings grant nothing.
    const { sharedWorkspaceConcurrency: _legacyConcurrency, ...normalized } = settings ?? {};
    input.workspaceSelection = selected;
    input.executionWorkspaceSettings = { ...normalized, sessionOnly: false };
    return;
  }
  const workspace = await resolveCooperativeTaskWorkspace(db, {
    companyId: scope.companyId, projectId: scope.projectId,
    executionWorkspaceId: selected?.kind === "existing" ? selected.workspaceId : null,
    executionWorkspaceSettings: { ...settings, ...(selected?.kind === "session_only" ? { sessionOnly: true } : {}) },
  });
  const resolvedSettings: Record<string, unknown> = workspace.executionWorkspaceSettings;
  const mode = resolvedSettings.sessionOnly ? "shared_workspace" : resolvedSettings.mode;
  if ((settings?.mode != null && settings.mode !== mode)
    || (input.executionWorkspacePreference != null && input.executionWorkspacePreference !== workspace.executionWorkspacePreference)) {
    throw unprocessable("Workspace settings conflict with the selected workspace.", { code: "PM_WORKSPACE_POLICY_CONFLICT" });
  }
  // Cooperative admission owns concurrency; legacy per-task writer settings grant nothing.
  const { sharedWorkspaceConcurrency: _legacyConcurrency, ...normalized } = resolvedSettings;
  // An unavailable explicit selection is kept, so dispatch and task creation still
  // check its project and existence; no selection runs in the project default directory.
  input.workspaceSelection = workspace.workspaceSelection?.selection ?? (selected?.kind === "existing" ? selected : null);
  input.executionWorkspaceSettings = { ...normalized, ...(mode !== undefined ? { mode } : {}) };
  input.executionWorkspacePreference = workspace.executionWorkspacePreference;
}

function warnMainWorkspace(scope: MainAgentDispatchScope, workspaceId: string | null, reason: string, message: string) {
  logger.warn({ companyId: scope.companyId, projectId: scope.projectId, agentId: scope.agentId, workspaceId,
    workspaceValidation: { reason } }, `Main dispatch workspace mismatch ignored: ${message}.`);
}

/** Preserve source gates; Main-provided workflow settings cannot grant execution authority. */
export function mainDispatchExecutionPolicy(scope: MainAgentDispatchScope, requested: unknown, source: unknown) {
  const raw = requested as Record<string, unknown> | null | undefined;
  if (raw && Object.keys(raw).some(key => !["requiredQualityReview", "mode", "commentRequired", "stages", "maxReviewRounds"].includes(key))) {
    throw forbidden("Main dispatch cannot override trust, authorization or service monitoring policy", { code: "PM_REVIEW_POLICY_DENIED" });
  }
  const base = issueExecutionPolicySchema.parse(source ?? {});
  const chosen = issueExecutionPolicySchema.parse(raw ?? {});
  if (chosen.mode !== "normal" || !chosen.commentRequired || chosen.stages.some(stage =>
    stage.participants.some(participant => participant.type === "agent" && participant.agentId !== scope.agentId))) {
    throw forbidden("Main dispatch requires normal review and cannot assign another agent as approver", { code: "PM_REVIEW_POLICY_DENIED" });
  }
  const stages = [...base.stages];
  for (const stage of chosen.stages) {
    if (!stages.some(existing => JSON.stringify(existing) === JSON.stringify(stage))) stages.push(stage);
  }
  // Owner 2026-11-16 (「直接把 PM 這個邏輯拔掉」, then 「開始 1~3」): no automatic dispatcher review stage.
  // A main reads the worker's result once on completion; it adds its own review stage only for risky work.
  const deliverables = new Map(base.requiredQualityReview?.deliverables.map(item => [item.key, item]) ?? []);
  for (const item of chosen.requiredQualityReview?.deliverables ?? []) {
    const existing = deliverables.get(item.key);
    if (existing && existing.label !== item.label) throw forbidden("An inherited quality requirement cannot be replaced");
    deliverables.set(item.key, item);
  }
  return issueExecutionPolicySchema.parse({ ...base, mode: "normal", commentRequired: true, stages,
    ...(chosen.maxReviewRounds != null ? { maxReviewRounds: chosen.maxReviewRounds } : {}),
    ...(deliverables.size ? { requiredQualityReview: { version: 1, deliverables: [...deliverables.values()] } } : {}),
  });
}

