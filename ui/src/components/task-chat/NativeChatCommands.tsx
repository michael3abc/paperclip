import { precedingTurnLabel } from "@/lib/native-chat-wait";
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Clock3, Ellipsis, Pause, Pencil, Play, RotateCw, Target, Trash2, X, type LucideIcon } from "lucide-react";
import { api } from "@/api/client";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { cn, formatDurationMs, formatTokens } from "@/lib/utils";
import { createUuid } from "@/lib/uuid";
import type { ActionCommandOption } from "@/context/EditorAutocompleteContext";
import { TaskChatComposerBar } from "./TaskChatComposerBar";

type Goal = { objective: string; status: string; updatedAt?: number | null; tokensUsed: number | null; tokenBudget: number | null; timeUsedSeconds: number | null };
type Catalog = { commands: string[]; skills: string[]; apps: string[]; plugins: string[] };
export type Snapshot = {
  model: string; provider: string; attached: boolean; nativePlan: boolean; compact?: boolean;
  revision?: string; builtins: string[]; goalKnown?: boolean; goal?: Goal | null; status?: string;
  updatedAt?: string; waiting?: boolean; costUsd?: number | null;
  goalReports?: { text: string; at: string }[];
  goalReportsUnavailable?: boolean;
  progress?: { text: string | null; at: string; textAt: string | null } | null;
  context?: { used: number | null; limit: number | null } | null;
  permissions?: Record<string, string>; catalog?: Catalog | null; catalogUnavailable?: boolean;
};
export type NativeChatProgress =
  | { kind: "queued"; runId?: string; text: string | null; textAt: string | null }
  | { kind: "goal"; reports: NonNullable<Snapshot["goalReports"]> };
type Operation = "set" | "pause" | "resume" | "clear" | "compact";
const help: Record<string, string> = {
  plan: "Plan in the current harness", goal: "Set or manage a goal", permissions: "Show current runtime permissions",
  skills: "List available skills", status: "Show live progress without sending a message", compact: "Compact conversation",
  context: "Show context usage", cost: "Show reported cost", review: "Review code in Claude",
  new: "Start fresh context here, preserving conversation history.",
};
const words = (list?: string[]) => list?.length ? list.join(" · ") : "—";
const time = (value?: string | null) => value ? new Date(value).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "—";
const amount = (value?: number | null) => value == null ? "—" : value.toLocaleString();

export function nativeOptions(data?: Snapshot): ActionCommandOption[] {
  const commands = [...new Set([...(data?.builtins ?? ["goal","plan","skills","permissions"]), ...Object.keys(help)])];
  const catalog = data?.catalog;
  const options: ActionCommandOption[] = [];
  const used = new Set<string>();
  function add(command: string, description: string, group: string, reason?: string, insertText?: string) {
    if (used.has(command)) return;
    used.add(command);
    options.push({ kind:"action", command, id:"action:" + command, name:command, aliases:[command],
      description, group, insertText, disabled:!!reason, disabledReason:reason });
  }
  for (const name of commands) {
    let reason;
    if (name === "new") continue;
    if (name === "plan") {
      if (data && !data.nativePlan) reason = "Plan mode unavailable on this host";
    } else if (!data?.attached) reason = data ? "Open a session first" : "Checking native session…";
    else if (name === "goal" && !data.goalKnown) reason = data.provider === "claude"
      ? "Claude does not expose thread goal controls" : "Goal state unavailable";
    else if (name === "compact" && !data.compact) reason = "Compaction unavailable";
    else if (name === "review" && !reviewCommand(data)) reason = "Native review unavailable";
    add(name, help[name] ?? name, "Native", reason);
  }
  const skills = new Set(catalog?.skills);
  for (const name of catalog?.commands ?? []) {
    if (!skills.has(name)) add(name, "Reported by the harness", "Project", "No verified handler yet");
  }
  for (const name of skills) add(name, "Use skill", "Skill", undefined, data?.provider === "codex" ? "$" + name : "/" + name);
  for (const name of catalog?.apps ?? []) add(name, "Mention app", "App", undefined, "$" + name);
  for (const name of catalog?.plugins ?? []) add(name, "Mention plugin", "Plugin", undefined, "@" + name);
  add("new", help.new!, "Paperclip");
  return options;
}

export function reviewCommand(data?: Snapshot) {
  return data?.provider === "claude" && data.catalog?.commands.find(name => name === "review" || name === "code-review");
}

export function useNativeChat(issueId: string | undefined, model: string, scope: string, active: boolean, readOnly: boolean, runId?: string) {
  const key = JSON.stringify([issueId, model, scope]);
  const endpoint = "/issues/" + issueId + "/chat-commands";
  const [record, setRecord] = useState<{ key: string; data: Snapshot; runId?: string }>();
  const [pane, setPane] = useState("");
  const [draft, setDraft] = useState<string | null>(null);
  const goalToggle = useRef<HTMLButtonElement>(null);
  const goalEditor = useRef<HTMLTextAreaElement>(null);
  const focusEdit = useRef(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const current = useRef(key);
  current.current = key;
  const sequence = useRef(0);
  const lock = useRef<string | null>(null);
  const data = record?.key === key ? record.data : undefined;
  async function refresh(catalog = false) {
    if (!issueId || lock.current === key || current.current !== key) return;
    const turn = ++sequence.current;
    try {
      const next = await api.get<Snapshot>(endpoint + (catalog ? "?catalog=1" : ""));
      if (turn !== sequence.current || current.current !== key) return;
      if (next.model !== model) throw new Error("Chat model changed. Refresh the session.");
      setRecord(prev => ({ key, runId, data: catalog || prev?.key !== key || !next.attached ? next :
        { ...next, catalog:prev.data.catalog, catalogUnavailable:prev.data.catalogUnavailable } }));
      setError("");
      return next;
    } catch (err) {
      if (turn === sequence.current && current.current === key) setError(err instanceof Error ? err.message : "Native session unavailable.");
    }
  }
  useEffect(() => {
    focusEdit.current = false;
    setPane(""); setNotice(""); setDraft(null); setError(""); setRecord(undefined); setPending(false);
  }, [key]);
  // A queued input can move to the next turn without changing the goal or its draft.
  useEffect(() => {
    void refresh(true);
    const focus = () => { if (!document.hidden) void refresh(true); };
    window.addEventListener("focus", focus);
    return () => { sequence.current++; window.removeEventListener("focus", focus); };
  }, [key, runId]);
  const activity = !error && record?.runId === runId ? data?.progress : null;
  // A native Goal can run between Paperclip turns. Render its snapshot in the
  // existing transcript slot, never as input, queued delivery or a saved reply.
  const showGoalReports = !runId && !active && !activity && !error && record?.runId === runId &&
    data?.attached && data.provider === "codex" && data.goalKnown && data.goal;
  const reports = showGoalReports ? data.goalReports : undefined;
  const progress = useMemo<NativeChatProgress | null>(() => {
    if (activity) return { kind: "queued", runId, text: activity.text?.trim() || null, textAt: activity.textAt };
    return reports?.length ? { kind: "goal", reports } : null;
  }, [activity, runId, reports]);
  // A live turn already carries the waiting label in its transcript header.
  const waitingWithoutText = !runId && activity && !activity.text?.trim();
  useEffect(() => {
    if (!issueId || (!active && !activity && !data?.goal && !pane)) return;
    const timer = window.setInterval(() => { if (!document.hidden && lock.current !== key) void refresh(!data?.attached); }, 15000);
    return () => window.clearInterval(timer);
  }, [key, runId, active, !!activity, !!data?.goal, data?.attached, pane]);
  async function apply(action: Operation, text?: string) {
    if (lock.current === key || !issueId || current.current !== key) return false;
    if (readOnly || !data?.revision || error) { setNotice("Refresh the native session and leave read-only mode first."); return false; }
    if (action === "clear" && !window.confirm("Clear this conversation’s goal?")) return false;
    if (action === "compact" && !window.confirm("Compact the current conversation?")) return false;
    lock.current = key; sequence.current++; setPending(true); setNotice("");
    try {
      const next = await api.post<Snapshot>(endpoint, { requestId:createUuid(), revision:data.revision, action, objective:text });
      if (current.current !== key) return false;
      setRecord({ key, runId, data: { ...data, goalReports: [], goalReportsUnavailable: false, ...next } });
      if (action === "compact") {
        setPane("context");
        setNotice("Compaction confirmed.");
      } else if (action === "set" || action === "clear") {
        setDraft(null);
        setPane("");
      }
      return true;
    } catch (err) {
      if (current.current === key) setNotice(err instanceof Error ? err.message : "Command not confirmed. Check status before trying again.");
      return false;
    } finally {
      if (lock.current === key) { lock.current = null; setPending(false); }
      if (current.current === key) void refresh(true);
    }
  }
  function startEdit() {
    if (readOnly || !data?.goalKnown) return;
    focusEdit.current = true;
    setDraft(previous => previous ?? data.goal?.objective ?? "");
  }
  function cancelEdit() {
    setDraft(null);
    goalToggle.current?.focus();
  }
  function open(name: string, edit = false) {
    setPane(name);
    setNotice("");
    if (edit) startEdit();
    void refresh(true);
  }
  function toggle(name: string) {
    if (pane === name) setPane("");
    else open(name);
  }
  const goal = data?.goal;
  const expanded = pane === "goal";
  const showStatus = pane === "status";
  const editing = expanded && draft !== null;
  useEffect(() => {
    // Focus only after an explicit edit request, never on a poll or disclosure.
    if (editing && focusEdit.current) {
      focusEdit.current = false;
      goalEditor.current?.focus();
    }
  }, [editing]);
  const disabled = pending || readOnly || !!error || !data?.goalKnown;
  const save = () => {
    if (!disabled && draft?.trim()) void apply("set", draft.trim());
  };
  const reload = <PanelAction icon={RotateCw} label="Refresh" disabled={pending} onClick={() => void refresh(true)} />;
  const visible = !!issueId && !!(goal || pane || waitingWithoutText || notice || error);
  const panel = visible ? (
    <TaskChatComposerBar
      data-testid="native-chat-panel"
      className="@container -mb-2 min-w-0 divide-y divide-border/50 bg-muted/35 text-xs shadow-none"
    >
      {(goal || expanded) && (
        <section aria-label="Session goal" className="px-2 py-1">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              ref={goalToggle}
              aria-expanded={expanded}
              onClick={() => toggle("goal")}
              className={disclosure}
            >
              <Target aria-hidden className={cn("size-4 shrink-0", goal?.status === "active" && "text-(--status-agent-running)")} />
              <span className="shrink-0 text-sm font-medium">Goal</span>
              {goal && (
                <span role="status" className={cn(
                  "truncate capitalize text-muted-foreground",
                  expanded ? "sr-only @xs:not-sr-only" : goal.status === "active" && "sr-only @sm:not-sr-only",
                )}>
                  {goal.status.replaceAll("_", " ")}
                </span>
              )}
              <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground", expanded && "rotate-180")} />
              {!expanded && goal && <>
                <span className="min-w-0 flex-1 truncate text-sm text-foreground/85">{goal.objective}</span>
                <span className="hidden shrink-0 text-muted-foreground tabular-nums @lg:inline">
                  {goalUsage(goal, true)}
                </span>
              </>}
            </button>
            {!editing && <>
              {expanded && !goal && reload}
              {expanded && goal && (
                <PanelAction label="Edit goal" icon={Pencil} disabled={disabled} onClick={startEdit} />
              )}
              {goal?.status === "active" && <PanelAction icon={Pause} label="Pause goal" disabled={disabled} onClick={() => void apply("pause")} />}
              {goal?.status === "paused" && <PanelAction icon={Play} label="Resume goal" disabled={disabled} onClick={() => void apply("resume")} />}
              {expanded && goal && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="More goal actions" title="More goal actions" className={actionStyle}>
                      <Ellipsis aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" side="top">
                    <DropdownMenuItem disabled={pending} onSelect={() => void refresh(true)}>
                      <RotateCw aria-hidden /> Refresh
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" disabled={disabled} onSelect={() => void apply("clear")}>
                      <Trash2 aria-hidden /> Clear goal
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>}
          </div>
          {expanded && (
            <div className="px-1.5 pt-1 pb-2">
              {editing ? (
                <>
                  <Textarea
                    ref={goalEditor} aria-label="Goal objective" placeholder="What should the agent accomplish?"
                    value={draft} maxLength={4000} disabled={disabled}
                    className="max-h-36 resize-none rounded-lg bg-background"
                    onChange={event => setDraft(event.target.value)}
                    onKeyDown={event => {
                      event.stopPropagation();
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === "Escape") cancelEdit();
                      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                        event.preventDefault();
                        save();
                      }
                    }}
                  />
                  <div className="mt-2 flex justify-end gap-2">
                    <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={cancelEdit}>Cancel</Button>
                    <Button type="button" variant="cta" size="sm" disabled={disabled || !draft.trim()} onClick={save}>
                      {pending ? "Saving…" : "Save goal"}
                    </Button>
                  </div>
                </>
              ) : goal ? (
                <>
                  <p className={detail}>{goal.objective}</p>
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground tabular-nums">
                    <span aria-hidden className="capitalize @xs:hidden">{goal.status.replaceAll("_", " ")}</span>
                    <span>{goalUsage(goal, false)}</span>
                    {goal.updatedAt != null && <span>Updated {time(new Date(goal.updatedAt < 1e12 ? goal.updatedAt * 1000 : goal.updatedAt).toISOString())}</span>}
                  </div>
                </>
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{data?.goalKnown ? "No active goal" : "Native goal controls unavailable."}</span>
                  {data?.goalKnown && <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={startEdit}>Set goal</Button>}
                </div>
              )}
            </div>
          )}
        </section>
      )}
      {showGoalReports && data.goalReportsUnavailable && (
        <p role="status" className="px-3 py-1 text-muted-foreground">Goal updates unavailable</p>
      )}
      {activity && (showStatus || waitingWithoutText) && (
        <section aria-label="Pending delivery" className="px-3 py-1.5 text-muted-foreground">
          <div className="flex min-w-0 items-center gap-2">
            <Clock3 aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">{precedingTurnLabel}</span>
            {showStatus && <>
              {reload}
              <PanelAction icon={X} label="Close" onClick={() => setPane("")} />
            </>}
          </div>
          {showStatus && (
            <div className="flex flex-wrap gap-x-3 pb-1 tabular-nums">
              <span>Updated {time(activity.at)}</span>
              {activity.textAt && <span>Last progress {time(activity.textAt)}</span>}
            </div>
          )}
        </section>
      )}
      {pane && !expanded && !(showStatus && activity) && (
        <section className="px-3 pb-2">
          <div className="flex items-center gap-1 py-1">
            <span className="mr-1 font-medium">/{pane}</span>
            <span className="mr-auto truncate text-muted-foreground">{data?.waiting ? "Waiting for input" : data?.status} · {time(data?.updatedAt)}</span>
            {reload}
            <PanelAction icon={X} label="Close" onClick={() => { setPane(""); setNotice(""); }} />
          </div>
          <div className="max-h-40 overflow-auto wrap-anywhere">
            {!data?.attached && <p>{data ? "Start this conversation to attach a live session." : "Reading session…"}</p>}
            {showStatus && !goal && <p>{data?.goalKnown ? "No goal" : "Goal unavailable"}</p>}
            {pane === "skills" && (data?.catalogUnavailable ? <p>Command catalog unavailable for this workspace.</p> :
              <div>Skills · {words(data?.catalog?.skills)}<br/>Apps · {words(data?.catalog?.apps)}<br/>Plugins · {words(data?.catalog?.plugins)}</div>)}
            {pane === "permissions" && <p>{words(Object.entries(data?.permissions ?? {}).map(([k,v]) => k + " · " + v))}</p>}
            {pane === "context" && <p>{amount(data?.context?.used)} / {amount(data?.context?.limit)} tokens</p>}
            {pane === "cost" && <p>{data?.costUsd == null ? "No priced turns reported." : "Reported turns · US$" + data.costUsd.toFixed(6)}</p>}
          </div>
        </section>
      )}
      {notice && <p className="px-3 py-2 wrap-anywhere" role="status">{notice}</p>}
      {error && <div className="flex items-center justify-between gap-2 px-3 py-1 wrap-anywhere" role="alert">
        Last known state · {error} {reload}
      </div>}
    </TaskChatComposerBar>
  ) : null;
  return { data, panel, progress, apply, open, error, refresh };
}

const actionStyle = "rounded-full text-muted-foreground sm:size-7";
const disclosure = "flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-1.5 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8";
const detail = "max-h-36 overflow-y-auto overscroll-contain text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere";

function goalUsage(goal: Goal, compact: boolean) {
  const format = compact ? formatTokens : amount;
  const tokens = goal.tokensUsed == null ? "—" : format(goal.tokensUsed);
  const budget = goal.tokenBudget == null ? "" : " / " + format(goal.tokenBudget);
  const elapsed = goal.timeUsedSeconds == null ? "" : " · " + formatDurationMs(goal.timeUsedSeconds * 1000);
  return tokens + budget + " tokens" + elapsed;
}

function PanelAction({ icon: Icon, label, disabled, onClick }: {
  icon: LucideIcon; label: string; disabled?: boolean; onClick: () => void;
}) {
  return (
    <Button type="button" variant="ghost" size="icon-sm" title={label} aria-label={label}
      disabled={disabled} onClick={onClick} className={actionStyle}>
      <Icon aria-hidden className="size-3.5" />
    </Button>
  );
}
