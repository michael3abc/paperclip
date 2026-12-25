import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { createUuid } from "@/lib/uuid";
import type { ActionCommandOption } from "@/context/EditorAutocompleteContext";

type Goal = { objective: string; status: string; updatedAt?: number | null; tokensUsed: number | null; tokenBudget: number | null; timeUsedSeconds: number | null };
type Catalog = { commands: string[]; skills: string[]; apps: string[]; plugins: string[] };
export type Snapshot = {
  model: string; provider: string; attached: boolean; nativePlan: boolean; compact?: boolean;
  revision?: string; builtins: string[]; goalKnown?: boolean; goal?: Goal | null; status?: string;
  updatedAt?: string; waiting?: boolean; costUsd?: number | null;
  progress?: { text: string | null; at: string; textAt: string | null } | null;
  context?: { used: number | null; limit: number | null } | null;
  permissions?: Record<string, string>; catalog?: Catalog | null; catalogUnavailable?: boolean;
};
type Operation = "set" | "pause" | "resume" | "clear" | "compact";
const help: Record<string, string> = {
  plan: "Plan in the current harness", goal: "Set or manage a goal", permissions: "Show current runtime permissions",
  skills: "List available skills", status: "Show live progress without sending a message", compact: "Compact conversation",
  context: "Show context usage", cost: "Show reported cost", review: "Review code in Claude",
  new: "Start fresh context here, preserving conversation history.",
};
const words = (list?: string[]) => list?.length ? list.join(" · ") : "—";
const time = (value?: string | null) => value ? new Date(value).toLocaleTimeString() : "—";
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
      if (data && !data.nativePlan) reason = "Native Plan unavailable on this host";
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

export function useNativeChat(issueId: string | undefined, model: string, scope: string, active: boolean, readOnly: boolean) {
  const key = JSON.stringify([issueId, model, scope]);
  const endpoint = "/issues/" + issueId + "/chat-commands";
  const [record, setRecord] = useState<{ key: string; data: Snapshot }>();
  const [pane, setPane] = useState("");
  const [objective, setObjective] = useState("");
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
      setRecord(prev => ({ key, data: catalog || prev?.key !== key || !next.attached ? next :
        { ...next, catalog:prev.data.catalog, catalogUnavailable:prev.data.catalogUnavailable } }));
      setError("");
      return next;
    } catch (err) {
      if (turn === sequence.current && current.current === key) setError(err instanceof Error ? err.message : "Native session unavailable.");
    }
  }
  useEffect(() => {
    setPane(""); setNotice(""); setObjective(""); setError(""); setRecord(undefined); setPending(false);
    void refresh(true);
    const focus = () => { if (!document.hidden) void refresh(true); };
    window.addEventListener("focus", focus);
    return () => { sequence.current++; window.removeEventListener("focus", focus); };
  }, [key]);
  useEffect(() => {
    if (!issueId || (!active && !data?.goal && !pane)) return;
    const timer = window.setInterval(() => { if (!document.hidden && lock.current !== key) void refresh(!data?.attached); }, 15000);
    return () => window.clearInterval(timer);
  }, [key, active, !!data?.goal, data?.attached, pane]);
  async function apply(action: Operation, text?: string) {
    if (lock.current === key || !issueId || current.current !== key) return false;
    if (readOnly || !data?.revision || error) { setNotice("Refresh the native session and leave read-only mode first."); return false; }
    if (action === "clear" && !window.confirm("Clear this conversation’s goal?")) return false;
    if (action === "compact" && !window.confirm("Compact the current conversation?")) return false;
    lock.current = key; sequence.current++; setPending(true); setNotice("");
    try {
      const next = await api.post<Snapshot>(endpoint, { requestId:createUuid(), revision:data.revision, action, objective:text });
      if (current.current !== key) return false;
      setRecord({ key, data:{ ...data, ...next } }); setObjective(""); setPane(action === "compact" ? "context" : "goal");
      setNotice(action === "compact" ? "Compaction confirmed." : "Goal updated.");
      return true;
    } catch (err) {
      if (current.current === key) setNotice(err instanceof Error ? err.message : "Command not confirmed. Check status before trying again.");
      return false;
    } finally {
      if (lock.current === key) { lock.current = null; setPending(false); }
      if (current.current === key) void refresh(true);
    }
  }
  function open(name: string) {
    setPane(name); setNotice(""); setObjective(name === "goal" ? data?.goal?.objective ?? "" : "");
    void refresh(true);
  }
  const goal = data?.goal;
  const activity = data?.progress;
  const disabled = pending || readOnly || !!error || !data?.goalKnown;
  const btn = "rounded px-2 py-1 text-xs hover:bg-accent disabled:opacity-50";
  const visible = !!issueId && !!(goal || pane || activity || notice || error);
  const panel = visible ? (
    <section data-testid="native-chat-panel" className="mb-2 min-w-0 rounded-lg border border-border/60 bg-muted/25 px-3 py-2 text-xs">
      {activity && <div className="mb-1" role="status">
        <strong>Waiting for the preceding turn · {time(activity.at)}</strong>
        <div className="text-muted-foreground">Your message is waiting. Latest progress from the original session</div>
        {activity.text && <p className="max-h-24 overflow-auto whitespace-pre-wrap break-words">{time(activity.textAt)} · {activity.text}</p>}
      </div>}
      {goal && <button type="button" onClick={() => open("goal")} className="flex w-full min-w-0 items-center gap-2 text-left">
        <strong className="shrink-0">Goal · {goal.status}</strong><span className="min-w-0 flex-1 truncate">{goal.objective}</span>
        <span className="shrink-0 text-muted-foreground">{amount(goal.tokensUsed)}{goal.tokenBudget != null ? " / " + amount(goal.tokenBudget) : ""} tokens · {amount(goal.timeUsedSeconds)}s</span>
      </button>}
      {pane && <div className="mt-1 max-h-52 overflow-auto break-words">
        <div className="flex items-center gap-2"><strong>/{pane}</strong><span>{data?.waiting ? "Waiting for input" : data?.status} · {time(data?.updatedAt)}</span>
          <button type="button" className={btn + " ml-auto"} onClick={() => void refresh(true)}>Refresh</button>
          <button type="button" className={btn} onClick={() => { setPane(""); setNotice(""); }}>Close</button></div>
        {!data?.attached && <p>{data ? "Start this conversation to attach a live session." : "Reading session…"}</p>}
        {pane === "status" && <div>{activity ? "Pending delivery" : data?.status} · {goal?.status ?? (data?.goalKnown ? "No goal" : "Goal unavailable")}</div>}
        {pane === "goal" && <>
          {goal?.updatedAt && <p>Updated · {time(new Date(goal.updatedAt < 1e12 ? goal.updatedAt * 1000 : goal.updatedAt).toISOString())}</p>}
          <p className="whitespace-pre-wrap break-words">{data?.goalKnown ? goal?.objective ?? "No active goal" : "Native goal controls unavailable."}</p>
          <div className="flex flex-wrap gap-1">
            {goal && <>
              <button type="button" className={btn} disabled={disabled} onClick={() => setObjective(goal.objective)}>Edit</button>
              <button type="button" className={btn} disabled={disabled || !["active","paused"].includes(goal.status)} onClick={() => void apply(goal.status === "paused" ? "resume" : "pause")}>{goal.status === "paused" ? "Resume" : "Pause"}</button>
              <button type="button" className={btn} disabled={disabled} onClick={() => void apply("clear")}>Clear</button>
            </>}
            <input aria-label="Goal objective" className="min-w-24 flex-1 rounded border px-2" value={objective} disabled={disabled} maxLength={4000}
              placeholder="Goal objective" onChange={e => setObjective(e.target.value)} onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} />
            <button type="button" className={btn} disabled={disabled || !objective.trim()} onClick={() => void apply("set",objective.trim())}>Save</button>
          </div>
        </>}
        {pane === "skills" && (data?.catalogUnavailable ? <p>Command catalog unavailable for this workspace.</p> :
          <div>Skills · {words(data?.catalog?.skills)}<br/>Apps · {words(data?.catalog?.apps)}<br/>Plugins · {words(data?.catalog?.plugins)}</div>)}
        {pane === "permissions" && <p>{words(Object.entries(data?.permissions ?? {}).map(([k,v]) => k + " · " + v))}</p>}
        {pane === "context" && <p>{amount(data?.context?.used)} / {amount(data?.context?.limit)} tokens</p>}
        {pane === "cost" && <p>{data?.costUsd == null ? "No priced turns reported." : "Reported turns · US$" + data.costUsd.toFixed(6)}</p>}
      </div>}
      {notice && <p role="status">{notice}</p>}{error && <p role="alert">Last known state · {error} <button type="button" className={btn} onClick={() => void refresh(true)}>Refresh</button></p>}
    </section>
  ) : null;
  return { data, panel, apply, open, error, refresh };
}
