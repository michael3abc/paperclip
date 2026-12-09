import type { ReactNode } from "react";
import type { ConversationTaskHandoff, Issue } from "@paperclipai/shared";
import { AgentTasksPanel } from "@/components/chat/AgentWorkPanels";
import { MainAgentLiveWorkPanel } from "@/components/chat/MainAgentLiveWorkPanel";
import { useCoordinatorChatTaskHandoffs } from "@/components/coordinator/CoordinatorChatTaskHandoffs";
import { CoordinatorConversationTasksPanel } from "@/components/coordinator/CoordinatorConversationTasksPanel";
import { CoordinatorCreatedTaskLink } from "@/components/coordinator/CoordinatorTaskCommitment";
import { TaskProgressPanel, useActiveIssueProgress } from "@/components/task-progress/TaskProgressPanel";
import { Button } from "@/components/ui/button";
import { SectionTitle } from "./SectionTitle";
import { TaskTodoPanel, type TodoPanelSections } from "./TaskTodoPanel";

type WorkingCard = {
  task: Parameters<typeof CoordinatorCreatedTaskLink>[0]["task"];
  details: ReactNode[];
};

/** Both identities matter: TODO references can use an identifier or a UUID. */
function workingCards(items: TodoPanelSections["workingItems"], handoffs: ConversationTaskHandoff[]): WorkingCard[] {
  const cards: WorkingCard[] = [];
  const byIdentity = new Map<string, WorkingCard>();
  const handoffByIdentity = new Map<string, ConversationTaskHandoff>();
  for (const handoff of handoffs) {
    handoffByIdentity.set(handoff.issueId, handoff);
    if (handoff.identifier) handoffByIdentity.set(handoff.identifier, handoff);
  }
  const add = (task: WorkingCard["task"], details?: ReactNode) => {
    const existing = byIdentity.get(task.issueId) ?? (task.identifier ? byIdentity.get(task.identifier) : undefined);
    const card = existing ?? { task, details: [] };
    if (!existing) cards.push(card);
    byIdentity.set(task.issueId, card);
    if (task.identifier) byIdentity.set(task.identifier, card);
    if (details) card.details.push(details);
  };
  for (const { task, details } of items) {
    const handoff = handoffByIdentity.get(task.id) ?? (task.identifier ? handoffByIdentity.get(task.identifier) : undefined);
    add({ ...handoff, ...task, issueId: task.id }, details);
  }
  for (const handoff of handoffs) {
    if (handoff.status === "in_progress") add(handoff);
  }
  return cards.sort((a, b) => Number(b.task.status === "in_progress") - Number(a.task.status === "in_progress"));
}

function ConversationSections({ issue, agentId, coordinatorWorkspaceEnabled, sections, tasks }: {
  issue: Issue;
  agentId: string;
  coordinatorWorkspaceEnabled: boolean;
  sections: TodoPanelSections;
  tasks: ReturnType<typeof useCoordinatorChatTaskHandoffs>;
}) {
  const cards = workingCards(sections.workingItems, tasks.handoffs);
  const progress = useActiveIssueProgress(issue.id);
  return <MainAgentLiveWorkPanel companyId={issue.companyId} agentId={agentId} renderSlots={({ working, finished }) => (
    <div className="space-y-4" data-testid="conversation-tasks-todo">
      <TaskProgressPanel issueRef={issue.id} hideEmpty />
      {sections.notice}
      {sections.needsYou}
      <section aria-label="Working" className="space-y-3">
        <SectionTitle>Working</SectionTitle>
        {working}
        {cards.map(({ task, details }) => <div key={task.issueId} className="overflow-hidden rounded-xl border border-border bg-card" data-testid="conversation-working-task">
          <CoordinatorCreatedTaskLink task={task} working />
          {details}
        </div>)}
        {tasks.isPending && tasks.fetchStatus !== "idle" && <p role="status" className="text-sm text-muted-foreground">Loading tasks…</p>}
        {tasks.isError && <div role="alert" className="text-sm text-destructive">
          Tasks couldn’t load. <Button size="xs" variant="ghost" onClick={() => void tasks.refetch()}>Retry</Button>
        </div>}
        {tasks.hasNextPage && <Button size="xs" variant="ghost" disabled={tasks.isFetchingNextPage} onClick={() => void tasks.fetchNextPage()}>
          {tasks.isFetchingNextPage ? "Loading…" : "Load more conversation tasks"}
        </Button>}
        {!working && cards.length === 0 && !progress.pending && !progress.active && !tasks.isError && !tasks.isPending && !tasks.hasNextPage
          && <p className="text-sm text-muted-foreground">Nothing running right now.</p>}
      </section>
      {sections.todo}
      <section aria-label="Finished earlier" className="space-y-3">
        <SectionTitle>Finished earlier</SectionTitle>
        {finished}
        {sections.finished}
        <details className="group" data-testid="agent-task-list">
          <summary className="cursor-pointer select-none text-xs font-medium uppercase tracking-(--tracking-caps) text-muted-foreground">All tasks from this conversation</summary>
          <div className="mt-3">
            {coordinatorWorkspaceEnabled
              ? <CoordinatorConversationTasksPanel conversationIssueId={issue.id} />
              : <AgentTasksPanel companyId={issue.companyId} agentId={agentId} excludeIssueId={issue.id} />}
          </div>
        </details>
      </section>
    </div>
  )} />;
}

/** Keeps TODO mutations and live transcript reads mounted once per Tasks tab. Order (Owner 2026-12-09): Progress,
 * Needs you, Working, TODO, Finished earlier; the TODO goal is not shown. */
export function ConversationTasksTodoPanel({ issue, agentId, coordinatorWorkspaceEnabled }: {
  issue: Issue;
  agentId: string;
  coordinatorWorkspaceEnabled: boolean;
}) {
  const tasks = useCoordinatorChatTaskHandoffs(issue.id, true, { includeClassic: true });
  return <TaskTodoPanel issue={issue} renderSections={sections => (
    <ConversationSections issue={issue} agentId={agentId} coordinatorWorkspaceEnabled={coordinatorWorkspaceEnabled} sections={sections} tasks={tasks} />
  )} />;
}
