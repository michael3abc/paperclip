import { describe, expect, it } from "vitest";
import {
  RUN_FAILURE_BACKOFF_BASE_MS,
  RUN_FAILURE_BACKOFF_CAP_MS,
  classifyRunFailure,
  effectiveRunFailureClass,
  runFailureBackoffMs,
  runFailureRetryAt,
  shouldAutoRetryRunFailure,
  shouldNotifyTransientFailure,
} from "./failure-classification.js";
import { createHostCircuitBreaker, hostCircuitKeyForAgent } from "../host-circuit-breaker.js";
import { transientFailureNoticeKey } from "./transient-failure-notice.js";

describe("liveness-first run failure classification", () => {
  it("does not retry an incompatible Claude Code installation", () => {
    expect(classifyRunFailure("claude_cli_version_incompatible")).toBe("deterministic");
    expect(shouldAutoRetryRunFailure("claude_cli_version_incompatible", 1)).toBe(false);
  });
  it("classifies upstream setup, native hello and prompt hook failures centrally", () => {
    for (const code of ["workspace_storage_pending", "remote_workspace_writer_pending", "codex_hello_probe_timeout", "opencode_hello_probe_timeout", "codex_hello_probe_timed_out", "harness_probe_timed_out"]) {
      expect(classifyRunFailure(code), code).toBe("transient");
      expect(shouldAutoRetryRunFailure(code, 500), code).toBe(true);
    }
    expect(classifyRunFailure("claude_prompt_blocked_by_hook")).toBe("deterministic");
    expect(shouldAutoRetryRunFailure("claude_prompt_blocked_by_hook", 1)).toBe(false);
    expect(classifyRunFailure("opencode_hello_probe_timeout_extra")).toBe("unknown");
  });
  it("treats adapter liveness codes and every former ccpocket uncertain code as transient", () => {
    for (const code of [
      "bridge_unavailable", "host_unavailable", "inactivity_timeout", "session_busy",
      "process_lost", "server_shutdown_interrupted", "abandoned_prior", "abandoned_liveness_reset",
      "adapter_failed", "timeout", "controller_lease_lost", "codex_transient_upstream",
      "manual_takeover", "input_source_unknown", "history_incomplete", "bridge_update_required",
      "background_state_unknown", "stop_unconfirmed", "unresolved_run", "execution_uncertain",
      "binding_changed", "stale_run", "binding_reconciliation_required", "agent_run_superseded",
      "workspace_binding_mismatch", "execution_reconciliation_required",
    ]) {
      expect(classifyRunFailure(code), code).toBe("transient");
    }
  });

  it("treats configuration failures as deterministic", () => {
    for (const code of [
      "project_access_denied", "native_provider_model_rejected", "provider_tool_definition_invalid",
      "adapter_engine_unavailable", "configuration_incomplete", "agent_not_invokable", "budget_blocked",
      "native_sandbox_disk_full", "sandbox_disk_full", "agent_interaction_delivery_denied", "antigravity_swarm_unavailable", "model_provider_mismatch",
    ]) {
      expect(classifyRunFailure(code), code).toBe("deterministic");
    }
  });

  it("classifies the ccpocket adapter 0.5.0 contract codes", () => {
    for (const code of [
      "attachment_download_failed", "history_mismatch", "input_rejected", "issue_unavailable",
      "native_session_unavailable", "paperclip_api_error", "project_query_failed", "project_relay_unavailable",
      "provider_error", "remote_boot_unreadable", "remote_context_unavailable", "session_configuration_changed",
      "session_identity_changed", "session_start_failed", "timed_out", "turn_interrupted", "user_input_required",
    ]) {
      expect(classifyRunFailure(code), code).toBe("transient");
    }
    for (const code of [
      "worktree_unavailable", "workspace_not_allowed", "invalid_config", "model_unavailable",
      "unsupported_provider", "project_pm_out_of_bounds", "worker_workspace_out_of_bounds", "pm_workspace_conflict",
      "chat_generation_mismatch", "session_authority_unsupported", "bridge_auth_missing", "paperclip_auth_missing",
      "cancelled", "legacy_pm_removed", "native_runtime_context_invalid",
    ]) {
      expect(classifyRunFailure(code), code).toBe("deterministic");
    }
    expect(shouldAutoRetryRunFailure("cancelled", 1)).toBe(false);
  });

  it("never retries a Bridge model/provider mismatch, including the first failure", () => {
    for (const attempt of [1, 2, 3, 4, 500]) {
      expect(shouldAutoRetryRunFailure("model_provider_mismatch", attempt)).toBe(false);
    }
  });

  it("treats missing and unrecognized codes as unknown", () => {
    expect(classifyRunFailure(null)).toBe("unknown");
    expect(classifyRunFailure(undefined)).toBe("unknown");
    expect(classifyRunFailure("  ")).toBe("unknown");
    expect(classifyRunFailure("setup_failed")).toBe("unknown");
    expect(classifyRunFailure("something_new")).toBe("unknown");
  });

  it("retries transient failures without limit and never retries deterministic ones", () => {
    expect(shouldAutoRetryRunFailure("bridge_unavailable", 1)).toBe(true);
    expect(shouldAutoRetryRunFailure("bridge_unavailable", 500)).toBe(true);
    expect(shouldAutoRetryRunFailure("project_access_denied", 1)).toBe(false);
  });

  it("retries unknown codes three times, then treats them as deterministic", () => {
    expect(effectiveRunFailureClass("setup_failed", 1)).toBe("transient");
    expect(effectiveRunFailureClass("setup_failed", 3)).toBe("transient");
    expect(effectiveRunFailureClass("setup_failed", 4)).toBe("deterministic");
    expect(shouldAutoRetryRunFailure(null, 4)).toBe(false);
  });

  it("backs off 30s x 2^n and caps at 30 minutes", () => {
    expect(runFailureBackoffMs(1)).toBe(RUN_FAILURE_BACKOFF_BASE_MS);
    expect(runFailureBackoffMs(2)).toBe(60_000);
    expect(runFailureBackoffMs(3)).toBe(120_000);
    expect(runFailureBackoffMs(6)).toBe(960_000);
    expect(runFailureBackoffMs(7)).toBe(RUN_FAILURE_BACKOFF_CAP_MS);
    expect(runFailureBackoffMs(10_000)).toBe(RUN_FAILURE_BACKOFF_CAP_MS);
    expect(runFailureBackoffMs(0)).toBe(RUN_FAILURE_BACKOFF_BASE_MS);
    expect(runFailureBackoffMs(Number.NaN)).toBe(RUN_FAILURE_BACKOFF_BASE_MS);
    const now = new Date("2026-11-13T00:00:00.000Z");
    expect(runFailureRetryAt(2, now).toISOString()).toBe("2026-11-13T00:01:00.000Z");
  });

  it("notifies exactly once, at the fifth consecutive failure", () => {
    expect([1, 2, 3, 4, 5, 6, 10].map(shouldNotifyTransientFailure)).toEqual([
      false, false, false, false, true, false, false,
    ]);
    expect(transientFailureNoticeKey("bridge_unavailable")).toBe("transient_failure_streak:bridge_unavailable");
    expect(transientFailureNoticeKey(null)).toBe("transient_failure_streak:unknown");
  });
});

describe("host circuit breaker", () => {
  it("opens on host failures with capped backoff, ignores other codes and closes on success", () => {
    let now = 0;
    const breaker = createHostCircuitBreaker({ now: () => now });
    expect(breaker.recordFailure("h1", "adapter_failed")).toBeNull();
    expect(breaker.recordFailure("h2", "remote_boot_unreadable")?.getTime()).toBe(30_000);
    expect(breaker.openUntil("h1")).toBeNull();
    expect(breaker.recordFailure("h1", "host_unavailable")?.getTime()).toBe(30_000);
    expect(breaker.recordFailure("h1", "bridge_unavailable")?.getTime()).toBe(60_000);
    for (let i = 0; i < 20; i += 1) breaker.recordFailure("h1", "host_unavailable");
    expect(breaker.openUntil("h1")?.getTime()).toBe(30 * 60_000);
    now = 31 * 60_000;
    expect(breaker.openUntil("h1")).toBeNull();
    breaker.recordFailure("h1", "host_unavailable");
    expect(breaker.takeNotice("h1")).toBe(false);
    now = 62 * 60_000;
    expect(breaker.takeNotice("h1")).toBe(true);
    expect(breaker.takeNotice("h1")).toBe(false);
    breaker.recordSuccess("h1");
    expect(breaker.openUntil("h1")).toBeNull();
    breaker.recordSuccess("h2");
    expect(breaker.snapshot()).toEqual([]);
  });

  it("keys CC Pocket agents by configured host or the local Bridge", () => {
    expect(hostCircuitKeyForAgent({ adapterType: "ccpocket_bridge", adapterConfig: { hostId: "D" } })).toBe("ccpocket_bridge:D");
    expect(hostCircuitKeyForAgent({ adapterType: "ccpocket_bridge", adapterConfig: {} })).toBe("ccpocket_bridge:local");
    expect(hostCircuitKeyForAgent({ adapterType: "codex_local", adapterConfig: {} })).toBeNull();
    expect(hostCircuitKeyForAgent(null)).toBeNull();
  });
});
