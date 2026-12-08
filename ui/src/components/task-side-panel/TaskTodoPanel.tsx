import { useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQueries, useQueryClient } from "@tanstack/react-query";
import { Hand, Target } from "lucide-react";
import type { Issue } from "@paperclipai/shared";
import { issuesApi } from "@/api/issues";
import { MarkdownBody } from "@/components/MarkdownBody";
import { StatusBadge } from "@/components/StatusBadge";
import { StatusIcon } from "@/components/StatusIcon";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useIssueTodoDocument } from "@/hooks/useIssueTodoDocument";
import { queryKeys } from "@/lib/queryKeys";
import { Link } from "@/lib/router";
import { createUuid } from "@/lib/uuid";
import {
  EMPTY_TODO_ANSWER,
  parseTodoDocument,
  todoAnswerEmpty,
  todoBatchComment,
  todoCancelComment,
  todoDisplayText,
  todoMarkdownText,
  todoOwnTask,
  todoView,
  TODO_OPEN_VISIBLE,
  type TodoAnswer,
  type TodoItem,
} from "@/lib/todo-document";
import { cn, relativeTime } from "@/lib/utils";

/**
 * The conversation's TODO as the Owner reads it: the goal, what needs the Owner, the open items in order with the
 * live status of their tasks, and what finished recently. The agent owns the list; the actions here only post a
 * comment in the conversation: asking the agent to cancel an item, or answering "Needs you" items. Answers are staged
 * on each item (approve / decline, or a picked option, plus an optional note) and sent together with one Submit.
 */

const LINKED_TASK_LIMIT = 12;
const SETTLED_TASK_STATUSES = new Set(["done", "cancelled"]);
type LinkedTask = Pick<Issue, "id" | "identifier" | "title" | "status"> & Partial<Pick<Issue, "blockerAttention">>;
type OpenState = "next" | "waiting" | "queued";

export function SectionTitle({ children, count, className }: { children: ReactNode; count?: number; className?: string }) {
  return (
    <h3 className={cn("flex items-center gap-1.5 text-xs font-medium uppercase tracking-(--tracking-caps) text-muted-foreground", className)}>
      {children}
      {count !== undefined && <span className="rounded-full bg-muted px-1.5 font-mono text-xs normal-case tracking-normal">{count}</span>}
    </h3>
  );
}

// Inside a row, a task link in the text keeps its link but not its own status glyph: the row's marker already
// shows the status, the way a row of the Tasks list does.
const ROW_MARKDOWN = "[&_.paperclip-markdown-issue-ref>svg]:hidden";

/**
 * Item text is the agent's markdown: links open, task identifiers such as HOM-389 link to their task, code and
 * emphasis render as elsewhere in the app. Long text is held to two lines (2 × leading-5) until "more" is clicked.
 */
function ItemText({ value, className, compact = false }: { value: string; className?: string; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const long = todoDisplayText(value).length > 96;
  return (
    <div className={cn("min-w-0", ROW_MARKDOWN, className)}>
      <div className={cn(long && !open && "max-h-10 overflow-hidden")}>
        <MarkdownBody className={compact ? "text-xs! leading-5!" : "text-sm! leading-5!"} softBreaks={false} linkIssueReferences>{todoMarkdownText(value)}</MarkdownBody>
      </div>
      {long && (
        <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline" onClick={() => setOpen(!open)}>
          {open ? "less" : "more"}
        </button>
      )}
    </div>
  );
}

function TaskChip({ reference, task }: { reference: string; task: LinkedTask | undefined }) {
  return (
    <Link
      // Opens the way the Tasks list does: a new tab, so the conversation stays where it is.
      to={`/issues/${task?.identifier ?? reference}`}
      disableIssueQuicklook
      target="_blank"
      rel="noreferrer"
      title={task?.title ?? reference}
      className="inline-flex max-w-full items-center gap-1 rounded-full border bg-background py-0.5 pl-2 pr-0.5 hover:bg-accent"
    >
      <span className="font-mono">{task?.identifier ?? reference}</span>
      {task ? <StatusBadge status={task.status} className="px-1.5 py-0" /> : <span className="pr-1.5" />}
    </Link>
  );
}

/**
 * The same status glyph the task lists use. An item whose linked task is still active shows that task's status; any
 * other open item is a plain to-do (a finished task does not make the item itself done). A task in progress always
 * shows the in-progress ring here, also while its worker waits for a scheduled re-check (Owner 2026-11-19): the
 * Tasks list shows a clock for that, which read as a stale marker in this list.
 */
function OpenGlyph({ task }: { task: LinkedTask | undefined }) {
  return task && !SETTLED_TASK_STATUSES.has(task.status)
    ? <StatusIcon status={task.status} blockerAttention={task.blockerAttention} className="mt-0.5 shrink-0" />
    : <StatusIcon status="todo" className="mt-0.5 shrink-0" />;
}

function FinishedRow({ item }: { item: TodoItem }) {
  const cancelled = item.status === "cancelled";
  return (
    <li className="flex items-start gap-2.5 px-3 py-2" data-testid={`todo-finished-${item.id}`}>
      <StatusIcon status={cancelled ? "cancelled" : "done"} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1 opacity-70">
        <ItemText value={item.text} className={cn(cancelled && "line-through decoration-muted-foreground/50")} />
        {item.note && (
          <div className={cn("mt-0.5", ROW_MARKDOWN)}>
            <MarkdownBody className="text-xs! leading-4!" softBreaks={false} linkIssueReferences>{todoMarkdownText(item.note)}</MarkdownBody>
          </div>
        )}
      </div>
      {item.closedAt && <time dateTime={item.closedAt} className="shrink-0 pt-0.5 text-xs text-muted-foreground">{relativeTime(item.closedAt)}</time>}
    </li>
  );
}

export interface TodoPanelSections {
  goal: ReactNode;
  needsYou: ReactNode;
  todo: ReactNode;
  finished: ReactNode;
  notice: ReactNode;
  workingItems: Array<{ item: TodoItem; task: LinkedTask; details: ReactNode }>;
}

export function TaskTodoPanel({ issue, renderSections }: {
  issue: Pick<Issue, "id"> & Partial<Pick<Issue, "identifier">>;
  /** Conversation Tasks reuses the same document, linked reads and mutation state. */
  renderSections?: (sections: TodoPanelSections) => ReactNode;
}) {
  const queryClient = useQueryClient();
  const todoQuery = useIssueTodoDocument(issue.id);
  const document = todoQuery.data ?? null;
  const parsed = useMemo(() => (document ? parseTodoDocument(document.body) : null), [document]);
  const view = useMemo(() => (parsed ? todoView(parsed) : null), [parsed]);
  const [showAllOpen, setShowAllOpen] = useState(false);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [requested, setRequested] = useState<ReadonlySet<number>>(() => new Set());

  // The task a row is about. Not a task the text only mentions in passing, and not this conversation itself
  // ("attach it to HOM-265"): neither is something the item is waiting on.
  const linkedTask = (item: TodoItem) => {
    const own = todoOwnTask(item);
    return own && own !== issue.identifier ? own : null;
  };
  // The text usually names the task, and that mention is already a link; the chip is for a task it does not name.
  const chipFor = (item: TodoItem) => {
    const reference = linkedTask(item);
    return reference && !todoDisplayText(item.text).includes(reference) ? reference : null;
  };
  const references = useMemo(() => {
    const all = [...(view?.open ?? []), ...(view?.owner ?? [])]
      .map((item) => { const own = todoOwnTask(item); return own && own !== issue.identifier ? own : null; })
      .filter((task): task is string => Boolean(task));
    return [...new Set(all)].slice(0, LINKED_TASK_LIMIT);
  }, [view, issue.identifier]);
  const taskQueries = useQueries({
    queries: references.map((reference) => ({
      queryKey: queryKeys.issues.detail(reference),
      queryFn: () => issuesApi.get(reference),
      staleTime: 30_000,
      retry: false,
    })),
  });
  const tasks = new Map<string, LinkedTask>();
  references.forEach((reference, index) => {
    const task = taskQueries[index]?.data;
    if (task) tasks.set(reference, task);
  });

  // A Chat conversation accepts a message only with a clientRequestId. Keep one id per request (item and
  // body) so a retry after a lost response is recognised by the server instead of posting it twice.
  const requestIds = useRef(new Map<string, string>());
  const requestIdFor = (key: string) => {
    let clientRequestId = requestIds.current.get(key);
    if (!clientRequestId) {
      clientRequestId = createUuid();
      requestIds.current.set(key, clientRequestId);
    }
    return clientRequestId;
  };
  const post = (key: string, body: string) => issuesApi.addComment(issue.id, body, undefined, undefined, undefined, requestIdFor(`${key}\n${body}`));
  const posted = (key: string, body: string) => {
    requestIds.current.delete(`${key}\n${body}`);
    void queryClient.invalidateQueries({ queryKey: queryKeys.issues.comments(issue.id) });
  };
  const cancel = useMutation({
    mutationFn: (item: TodoItem) => post(`cancel:${item.id}`, todoCancelComment(item)),
    onSuccess: (_comment, item) => {
      posted(`cancel:${item.id}`, todoCancelComment(item));
      setRequested((current) => new Set(current).add(item.id));
      setConfirming(null);
    },
  });

  // "Needs you" items: the Owner stages an answer on each item (approve / decline, or a picked option, plus an
  // optional note) and sends them all with one Submit, so the agent wakes once for the whole batch.
  const [drafts, setDrafts] = useState<ReadonlyMap<number, TodoAnswer>>(() => new Map());
  const [noteOpen, setNoteOpen] = useState<ReadonlySet<number>>(() => new Set());
  const [ownerSent, setOwnerSent] = useState<ReadonlySet<number>>(() => new Set());
  const submit = useMutation({
    mutationFn: (entries: ReadonlyArray<{ item: TodoItem; answer: TodoAnswer }>) => {
      const body = todoBatchComment(entries);
      return post(`answers:${entries.map(({ item }) => item.id).join(",")}`, body).then(() => body);
    },
    onSuccess: (body, entries) => {
      posted(`answers:${entries.map(({ item }) => item.id).join(",")}`, body);
      const ids = entries.map(({ item }) => item.id);
      setOwnerSent((current) => new Set([...current, ...ids]));
      setDrafts((current) => { const next = new Map(current); ids.forEach((id) => next.delete(id)); return next; });
    },
  });
  const patchDraft = (id: number, patch: Partial<TodoAnswer>) => {
    submit.reset();
    setDrafts((current) => {
      const merged = { ...(current.get(id) ?? EMPTY_TODO_ANSWER), ...patch };
      const next = new Map(current);
      if (todoAnswerEmpty(merged)) next.delete(id); else next.set(id, merged);
      return next;
    });
  };
  const toggleNote = (id: number) => setNoteOpen((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const renderNotice = (notice: ReactNode) => renderSections
    ? renderSections({ goal: null, needsYou: null, todo: null, finished: null, notice, workingItems: [] })
    : notice;
  if (todoQuery.isPending) return renderNotice(<p role="status" className="text-sm text-muted-foreground">Loading TODO…</p>);
  if (todoQuery.isError) return renderNotice(<p role="alert" className="text-sm text-destructive">Could not load the TODO.</p>);
  if (!document) {
    if (renderSections) return renderNotice(null);
    return renderNotice(
      <div className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground" data-testid="todo-empty">
        <p className="font-medium text-foreground">No TODO yet</p>
        <p className="mt-1">The agent writes its goal and checklist here when it takes on work.</p>
      </div>
    );
  }
  if (!parsed || !view) {
    return renderNotice(
      <div className="space-y-3" data-testid="todo-legacy">
        <p className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          This TODO is in the earlier text format. It becomes a structured list the next time the agent edits it.
        </p>
        <MarkdownBody>{document.body}</MarkdownBody>
      </div>
    );
  }

  // The first open item whose task is not still running is what the agent does next; items with a running task wait.
  let nextAssigned = false;
  const openState = (item: TodoItem): OpenState => {
    const reference = linkedTask(item);
    const task = reference ? tasks.get(reference) : undefined;
    if (task && !SETTLED_TASK_STATUSES.has(task.status)) return "waiting";
    if (nextAssigned) return "queued";
    nextAssigned = true;
    return "next";
  };
  const openRows = view.open.map((item) => ({ item, state: openState(item) }));
  const cancelButton = (item: TodoItem) => requested.has(item.id) ? (
    <span className="shrink-0 pt-0.5 text-xs text-muted-foreground">Cancel requested</span>
  ) : (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="shrink-0 text-muted-foreground hover:text-destructive"
      aria-expanded={confirming === item.id}
      onClick={() => setConfirming(confirming === item.id ? null : item.id)}
    >
      Cancel
    </Button>
  );
  const cancelConfirmation = (item: TodoItem) => confirming === item.id && (
    <div className="ml-6.5 mt-2 rounded-lg border bg-muted/40 p-2.5 text-xs" role="group" aria-label={`Cancel item ${item.id}`}>
      <p className="text-muted-foreground">
        Ask the agent to cancel this item? It stops {linkedTask(item) ? <span className="font-mono text-foreground">{item.task}</span> : "the work"} behind it and carries on with the rest.
      </p>
      {cancel.isError && <p role="alert" className="mt-1 text-destructive">Could not send the request. Try again.</p>}
      <div className="mt-2 flex gap-2">
        <Button type="button" variant="destructive" size="xs" disabled={cancel.isPending} onClick={() => cancel.mutate(item)}>
          {cancel.isPending ? "Sending…" : "Cancel item"}
        </Button>
        <Button type="button" variant="outline" size="xs" disabled={cancel.isPending} onClick={() => setConfirming(null)}>Keep</Button>
      </div>
    </div>
  );
  const waitingRows = renderSections ? openRows.filter(({ state }) => state === "waiting") : [];
  const pendingRows = renderSections ? openRows.filter(({ state }) => state !== "waiting") : openRows;
  const visibleOpen = showAllOpen ? pendingRows : pendingRows.slice(0, TODO_OPEN_VISIBLE);
  const percent = view.created > 0 ? Math.round((view.closed / view.created) * 100) : 0;

  const goal = (
    <section aria-label="Goal" className="rounded-xl border bg-card p-3">
      <div className="flex items-center justify-between gap-3">
        <SectionTitle><Target className="h-3.5 w-3.5" />Goal</SectionTitle>
        {view.created > 0 && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="todo-progress">
            <span className="font-mono">{view.closed}/{view.created}</span>
            <span className="h-1.5 w-16 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={view.created} aria-valuenow={view.closed}>
              <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${percent}%` }} />
            </span>
          </div>
        )}
      </div>
      {parsed.goal
        ? <ItemText value={parsed.goal} className="mt-2 font-medium" />
        : <p className="mt-2 text-sm text-muted-foreground">The agent has not written a goal yet.</p>}
      {parsed.stop && (
        <p className="mt-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <span className="font-medium text-foreground/80">Stop when</span> {todoDisplayText(parsed.stop)}
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">Updated {relativeTime(document.updatedAt)}</p>
    </section>
  );
  const needsYou = view.owner.length > 0 && (() => {
    const staged = view.owner
      .filter((item) => !ownerSent.has(item.id) && drafts.has(item.id))
      .map((item) => ({ item, answer: drafts.get(item.id)! }));
    const waiting = view.owner.filter((item) => !ownerSent.has(item.id)).length;
    return (
      <section aria-label="Needs you" className="rounded-xl border border-amber-500/40 bg-amber-500/[0.07] p-3" data-testid="todo-owner">
        <SectionTitle count={view.owner.length} className="text-amber-700 dark:text-amber-300"><Hand className="h-3.5 w-3.5" />Needs you</SectionTitle>
        <ul className="mt-2 space-y-3">
          {view.owner.map((item) => {
            const sent = ownerSent.has(item.id);
            const draft = drafts.get(item.id) ?? EMPTY_TODO_ANSWER;
            const showNote = noteOpen.has(item.id) || draft.note.length > 0;
            return (
              <li key={item.id} data-testid={`todo-owner-${item.id}`}>
                <div className="flex items-start gap-2.5">
                  <OpenGlyph task={linkedTask(item) ? tasks.get(item.task!) : undefined} />
                  <div className="min-w-0 flex-1">
                    <ItemText value={item.text} />
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="font-mono">#{item.id}</span>
                      {chipFor(item) && <TaskChip reference={item.task!} task={tasks.get(item.task!)} />}
                    </div>
                  </div>
                  {sent && <span className="shrink-0 pt-0.5 text-xs text-muted-foreground">Answered</span>}
                </div>
                {!sent && (
                  <div className="ml-6.5 mt-2 space-y-2 text-xs" role="group" aria-label={`Answer item ${item.id}`}>
                    <div className="flex flex-wrap gap-1.5">
                      {item.options.length > 0 ? item.options.map((option) => (
                        <Button
                          key={option}
                          type="button"
                          variant={draft.choice === option ? "default" : "outline"}
                          size="xs"
                          aria-pressed={draft.choice === option}
                          onClick={() => patchDraft(item.id, { choice: draft.choice === option ? null : option, decision: null })}
                        >
                          {option}
                        </Button>
                      )) : (
                        <>
                          <Button type="button" variant={draft.decision === "approve" ? "default" : "outline"} size="xs" aria-pressed={draft.decision === "approve"}
                            onClick={() => patchDraft(item.id, { decision: draft.decision === "approve" ? null : "approve" })}>
                            Approve
                          </Button>
                          <Button type="button" variant={draft.decision === "decline" ? "destructive" : "outline"} size="xs" aria-pressed={draft.decision === "decline"}
                            onClick={() => patchDraft(item.id, { decision: draft.decision === "decline" ? null : "decline" })}>
                            Decline
                          </Button>
                        </>
                      )}
                      <Button type="button" variant="ghost" size="xs" aria-expanded={showNote} onClick={() => toggleNote(item.id)}>
                        {item.options.length > 0 ? "Other / note" : "Note"}
                      </Button>
                    </div>
                    {showNote && (
                      <Textarea
                        value={draft.note}
                        onChange={(event) => patchDraft(item.id, { note: event.target.value })}
                        placeholder={item.options.length > 0 ? "Another answer, or a note on your choice." : "Optional note for the agent."}
                        aria-label={`Note for item ${item.id}`}
                        className="min-h-16 bg-background"
                      />
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {waiting > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-amber-500/30 pt-2.5 text-xs" data-testid="todo-owner-submit">
            <Button
              type="button"
              size="xs"
              disabled={submit.isPending || staged.length === 0}
              onClick={() => submit.mutate(staged)}
            >
              {submit.isPending ? "Sending…" : staged.length === 0 ? "Submit answers" : `Submit ${staged.length} ${staged.length === 1 ? "answer" : "answers"}`}
            </Button>
            {staged.length > 0 && (
              <Button type="button" variant="ghost" size="xs" disabled={submit.isPending}
                onClick={() => { submit.reset(); setDrafts((current) => { const next = new Map(current); staged.forEach(({ item }) => next.delete(item.id)); return next; }); }}>
                Clear
              </Button>
            )}
            <span className="text-muted-foreground">
              {staged.length === 0 ? "Answer one or more items, then submit once." : `${waiting - staged.length} not answered yet. The agent is told once, when you submit.`}
            </span>
            {submit.isError && <p role="alert" className="w-full text-destructive">Could not send. Try again.</p>}
          </div>
        )}
      </section>
    );
  })();

  const todo = (
    <section aria-label="To do" className="space-y-2">
      <SectionTitle count={pendingRows.length}>{renderSections ? "TODO" : "To do"}</SectionTitle>
      {pendingRows.length === 0 ? (
        <p className="rounded-xl border border-dashed px-3 py-3 text-sm text-muted-foreground">Nothing open. The agent picks the next direction from here.</p>
      ) : (
        <ul className="divide-y rounded-xl border bg-card">
          {visibleOpen.map(({ item, state }) => (
            <li key={item.id} className="px-3 py-2.5" data-testid={`todo-open-${item.id}`} data-state={state}>
              <div className="flex items-start gap-2.5">
                <OpenGlyph task={linkedTask(item) ? tasks.get(item.task!) : undefined} />
                <div className="min-w-0 flex-1">
                  <ItemText value={item.text} className={cn(state === "next" && "font-medium")} />
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="font-mono">#{item.id}</span>
                    {state === "next" && <span className="rounded-full bg-blue-500/10 px-1.5 py-0.5 font-medium text-blue-700 dark:text-blue-300">Next</span>}
                    {chipFor(item) && <TaskChip reference={item.task!} task={tasks.get(item.task!)} />}
                  </div>
                </div>
                {cancelButton(item)}
              </div>
              {cancelConfirmation(item)}
            </li>
          ))}
        </ul>
      )}
      {pendingRows.length > TODO_OPEN_VISIBLE && (
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setShowAllOpen(!showAllOpen)}>
          {showAllOpen ? "Show fewer" : `Show ${pendingRows.length - TODO_OPEN_VISIBLE} more`}
        </Button>
      )}
    </section>
  );
  const finished = (
    <>
      {view.recent.length > 0 && (
        <section aria-label="Recently finished" className="space-y-2" data-testid="todo-recent">
          <SectionTitle>Recently finished</SectionTitle>
          <ul className="divide-y rounded-xl border bg-card">{view.recent.map((item) => <FinishedRow key={item.id} item={item} />)}</ul>
        </section>
      )}

      {view.earlier.length > 0 && (
        <details className="group" data-testid="todo-earlier">
          <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground hover:text-foreground">
            {view.earlier.length} finished earlier
          </summary>
          <ul className="mt-2 divide-y rounded-xl border bg-card">{view.earlier.map((item) => <FinishedRow key={item.id} item={item} />)}</ul>
        </details>
      )}
    </>
  );
  if (renderSections) return renderSections({
    goal, needsYou, todo, finished, notice: null,
    workingItems: waitingRows.map(({ item }) => {
      const task = tasks.get(linkedTask(item)!)!;
      return { item, task, details: <div key={item.id} className="px-3 pb-2.5" data-testid={`todo-working-${item.id}`}>
        <div className="flex items-start gap-2.5">
          <div className="min-w-0 flex-1 text-muted-foreground">
            {todoDisplayText(item.text) !== task.title && <ItemText value={item.text} compact />}
          </div>
          {cancelButton(item)}
        </div>
        {cancelConfirmation(item)}
      </div> };
    }),
  });
  return <div className="space-y-4" data-testid="todo-panel">{goal}{needsYou}{todo}{finished}</div>;
}
