import { defaultCreateValues } from "../components/agent-config-defaults";

export function buildNewAgentRuntimeConfig(input?: {
  heartbeatEnabled?: boolean;
  intervalSec?: number;
  fixedWorkspaceCwd?: string;
}): Record<string, unknown> {
  const config: Record<string, unknown> = {
    ...(input?.fixedWorkspaceCwd?.trim() ? { workspaceBinding: { mode: "fixed", cwd: input.fixedWorkspaceCwd.trim() } } : {}),
    heartbeat: {
      enabled: input?.heartbeatEnabled ?? defaultCreateValues.heartbeatEnabled,
      intervalSec: input?.intervalSec ?? defaultCreateValues.intervalSec,
      wakeOnDemand: true,
      skipTimerWhenNoActionableWork: true,
      cooldownSec: 10,
    },
  };

  return config;
}

export function buildOnboardingAgentRuntimeConfig(
  savedRuntimeConfig: Record<string, unknown> = {},
  options?: { preserveExisting?: boolean },
): Record<string, unknown> {
  const { aiConnection: _savedBinding, ...runtimeConfig } = savedRuntimeConfig;
  return {
    ...runtimeConfig,
    ...(!options?.preserveExisting ? buildNewAgentRuntimeConfig() : {}),
  };
}
