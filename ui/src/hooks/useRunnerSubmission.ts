import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isAgentStatusInvokable, type Agent, type TaskInterruptionPresentation } from "@paperclipai/shared";
import type { IssueChatComment, IssueChatLinkedRun } from "@/lib/issue-chat-messages";
import { CommentSubmissionUnknownError } from "@/lib/comment-submit-result";
import { isLiveIssueRun, isTerminalIssueStatus } from "@/lib/liveIssueIds";

interface Submission {
  attemptId: number;
  issueId: string | null;
  agentId: string;
  previousAgentId: string | null;
  runIds: Set<string>;
  clientRequestId: string;
  interruptionKey: string;
  interruptionIntentId: string | null;
  reopeningStatus: string | null;
  takingLonger: boolean;
}

type SubmissionAgent = Partial<Pick<Agent, "status" | "orgChainHealth">>;

function agentBlocksStartup(agent: SubmissionAgent | undefined) {
  return (agent?.status !== undefined && !isAgentStatusInvokable(agent.status)) ||
    agent?.orgChainHealth?.status === "invalid_org_chain";
}

function hasWorkingInterruption(
  interruption: TaskInterruptionPresentation | null | undefined,
  agentId: string | null,
  linkedRuns: readonly IssueChatLinkedRun[],
  comments: readonly IssueChatComment[],
  continuationPending: boolean,
): boolean {
  if (interruption?.state !== "working") return false;
  const { observedRunId } = interruption;
  if (!observedRunId || continuationPending || interruption.intentId || interruption.recoveryStep ||
    interruption.retryWait || interruption.retryAction || interruption.canRetry || interruption.nextRetryAt ||
    interruption.userAction || interruption.responsibility !== "system" ||
    interruption.sourceRunIds.some(id => id !== observedRunId)) return true;

  // Detail and run history can arrive in either order. Only the exact
  // observed run's completed success can settle this synthetic startup row.
  const run = linkedRuns.find(run => run.runId === observedRunId);
  if (!run || run.agentId !== agentId || run.status !== "succeeded" ||
    (run.execution && run.execution.phase !== "completed")) return true;
  const finishedAt = run.finishedAt ? new Date(run.finishedAt).getTime() : NaN;
  if (!Number.isFinite(finishedAt)) return true;
  const runCreatedAt = new Date(run.createdAt).getTime();
  if (linkedRuns.some(candidate => isLiveIssueRun(candidate) ||
    (candidate.status === "scheduled_retry" && new Date(candidate.createdAt).getTime() >= runCreatedAt))) return true;

  return comments.some(comment => {
    if (comment.authorType !== "user") return false;
    if (comment.clientStatus || comment.queueState) return true;
    if (comment.consumedByRunId || comment.steeredIntoRunId) return false;
    const submittedAt = new Date(comment.createdAt).getTime();
    return submittedAt > finishedAt || (comment.followUpRequested === true && submittedAt >= runCreatedAt);
  });
}

const EMPTY_LINKED_RUNS: readonly IssueChatLinkedRun[] = [];

export function useRunnerSubmission({
  issueId,
  agentId,
  agent,
  blocked = false,
  comments,
  issueStatus,
  runId,
  linkedRuns = EMPTY_LINKED_RUNS,
  interruption,
  continuationPending = false,
  onRefresh,
}: {
  issueId: string | null;
  agentId: string | null;
  agent?: SubmissionAgent;
  blocked?: boolean;
  comments: readonly IssueChatComment[];
  issueStatus?: string;
  runId: string | null;
  linkedRuns?: readonly IssueChatLinkedRun[];
  interruption?: TaskInterruptionPresentation | null;
  continuationPending?: boolean;
  onRefresh?: () => void | Promise<unknown>;
}) {
  const [submission, setSubmission] = useState<Submission | null>(null);
  const nextAttemptId = useRef(0);
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  const interruptionKey = JSON.stringify([
    interruption?.intentId, interruption?.state, interruption?.observedRunId,
  ]);
  const interruptionWorking = useMemo(
    () => hasWorkingInterruption(interruption, agentId, linkedRuns, comments, continuationPending),
    [interruption, agentId, linkedRuns, comments, continuationPending],
  );
  // A reassignment can still be saving. The previous assignee's availability
  // does not decide whether the selected recipient can respond.
  const startupBlocked = blocked ||
    ((!submission || submission.agentId === agentId) && agentBlocksStartup(agent));
  const savedComment = submission && comments.find(comment =>
    comment.clientRequestId === submission.clientRequestId && !comment.clientStatus);
  const acknowledgedAt = savedComment ? new Date(savedComment.createdAt).getTime() : null;
  const submissionRuns = submission && savedComment ? linkedRuns.filter(run =>
    run.agentId === submission.agentId && (
      run.runId === savedComment.consumedByRunId || run.runId === savedComment.steeredIntoRunId ||
      (!submission.runIds.has(run.runId) && acknowledgedAt !== null &&
        new Date(run.createdAt).getTime() >= acknowledgedAt)
    )) : [];
  const settled = Boolean(submission && (
    runId || startupBlocked ||
    (isTerminalIssueStatus(issueStatus) && submission.reopeningStatus !== issueStatus) ||
    (submission.agentId !== agentId && submission.previousAgentId !== agentId) ||
    (submission.issueId && submission.issueId !== issueId) ||
    (interruption && interruption.state !== "working" &&
      interruptionKey !== submission.interruptionKey &&
      ((interruption.intentId !== null && interruption.intentId !== submission.interruptionIntentId) ||
        submissionRuns.some(run => run.runId === interruption.observedRunId))) ||
    submissionRuns.some(run =>
      run.status !== "queued" && run.status !== "running")
  ));
  const pending = submission !== null && !settled;
  const takingLonger = submission?.takingLonger ?? false;
  const attemptId = submission?.attemptId;

  useLayoutEffect(() => {
    if (settled) {
      setSubmission(null);
    } else if (submission?.reopeningStatus && !isTerminalIssueStatus(issueStatus)) {
      setSubmission(current => current ? { ...current, reopeningStatus: null } : current);
    }
  }, [settled, issueStatus, submission?.reopeningStatus]);

  useEffect(() => {
    if (!pending) return;
    const timeout = window.setTimeout(() => {
      setSubmission(current => current && current.attemptId === attemptId
        ? { ...current, takingLonger: true } : current);
      void refreshRef.current?.();
    }, 10_000);
    return () => window.clearTimeout(timeout);
  }, [pending, attemptId]);

  const begin = useCallback((clientRequestId: string, recipient?: { agentId: string | null; agent?: SubmissionAgent }, reopen = false) => {
    const targetAgentId = recipient ? recipient.agentId : agentId;
    const targetAgent = recipient ? recipient.agent : agent;
    const next: Submission | null = targetAgentId && !blocked && !agentBlocksStartup(targetAgent) ? {
      issueId, agentId: targetAgentId, previousAgentId: agentId, interruptionKey, clientRequestId,
      interruptionIntentId: interruption?.intentId ?? null,
      reopeningStatus: reopen && isTerminalIssueStatus(issueStatus) ? issueStatus! : null,
      attemptId: ++nextAttemptId.current, takingLonger: false,
      runIds: new Set(linkedRuns.map(run => run.runId)),
    } : null;
    setSubmission(next);
    return next?.attemptId ?? null;
  }, [agentId, agent, blocked, issueId, issueStatus, interruptionKey, interruption?.intentId, linkedRuns]);

  const reject = useCallback((attempt: number | null, error: unknown) => {
    setSubmission(current => {
      if (!current || current.attemptId !== attempt) return current;
      return error instanceof CommentSubmissionUnknownError
        ? { ...current, takingLonger: true } : null;
    });
  }, []);

  return { pending, agentId: pending ? submission.agentId : null, takingLonger, begin, reject, blocked: startupBlocked, interruptionWorking };
}
