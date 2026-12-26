import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowUp, ChevronDown, Hash, LockKeyhole, MessageSquarePlus, MessagesSquare, Plus, Settings2, Square, Users } from "lucide-react";
import type { Agent } from "@paperclipai/shared";
import { groupChatsApi, type ChatGroup, type GroupMessage } from "@/api/groupChats";
import { useAgentChatNavigation } from "@/hooks/useAgentChatNavigation";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { Link, useNavigate, useParams } from "@/lib/router";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { MarkdownBody } from "@/components/MarkdownBody";
import { groupRecipients, unavailable, type ComposerMode } from "./groupChatComposer";
import { groupSystemMessage } from "./groupChatCopy";
import { cn } from "@/lib/utils";

const modes = { chat: "Chat", round: "Round robin", note: "Note" };
const discussionLabels = { mention: "Replies", everyone: "Everyone", round: "Round robin" };
const states = { waiting: "Waiting", sent: "Sent", working: "Replying", answered: "Replied", failed: "Failed", stopped: "Stopped" };
const destination = (id?: string, topic?: string) => "/chat-groups" + (id ? "/" + id : "") + (topic ? "/" + topic : "");
const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(i => i !== id) : [...ids, id];
const errorMessage = (error: unknown) => groupSystemMessage(error instanceof Error ? error.message : undefined, "Something went wrong. Refresh the page and try again.");
const time = (date: string) => new Date(date).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

export function GroupChats() {
  const { companyId, userId, agents, session } = useAgentChatNavigation();
  const { setBreadcrumbs } = useBreadcrumbs();
  useEffect(() => setBreadcrumbs([{ label: "Group" }]), [setBreadcrumbs]);
  if (agents.error || session.error) return <p role="alert">{errorMessage(agents.error ?? session.error)}</p>;
  if (!companyId || !agents.data || !session.isSuccess) return <p role="status">Loading groups…</p>;
  return <Workspace key={companyId + ":" + userId} company={companyId} person={userId ?? "local"} agents={agents.data} />;
}

function Workspace({ company, person, agents }: { company: string; person: string; agents: Agent[] }) {
  const { groupId, topicId } = useParams();
  const navigate = useNavigate();
  const api = groupChatsApi(company);
  const client = useQueryClient();
  const key = ["group-chats", company, person];
  const [editing, setEditing] = useState<ChatGroup | "new" | null>(null);
  const groups = useQuery({ queryKey: key, queryFn: api.list });
  const group = groups.data?.find(g => g.id === groupId);
  const topics = useQuery({ queryKey: [...key, groupId], queryFn: () => api.topics(groupId!), enabled: !!group });
  const topic = topics.data?.find(t => t.id === topicId);
  const refresh = () => client.invalidateQueries({ queryKey: key });
  return <div className="flex h-(--sz-calc-38) min-h-80 min-w-0 flex-1 md:h-full overflow-hidden rounded-lg border border-border bg-background">
    <aside className={cn("flex w-full flex-col gap-1 overflow-y-auto border-r border-border bg-muted/20 p-3 md:w-60 md:shrink-0", group && "hidden md:flex")}>
      <div className="flex items-center justify-between px-2 py-1">
        <h1 className="font-semibold">Group</h1>
        <Button variant="ghost" size="icon" aria-label="Create group" title="Create group" onClick={() => setEditing("new")}><Plus /></Button>
      </div>
      {groups.isPending && <p role="status" className="p-2 text-sm">Loading…</p>}
      {groups.error && <p role="alert" className="p-2 text-sm text-destructive">{errorMessage(groups.error)}</p>}
      {groups.data?.map(g => <Link key={g.id} to={destination(g.id)} className={cn("flex items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-accent",
        group?.id === g.id && "bg-accent font-medium")}><LockKeyhole className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{g.name}</span><span className="ml-auto text-xs text-muted-foreground">{g.agentIds.length}</span></Link>)}
      {groups.data?.length === 0 && <Button variant="outline" className="mt-3" onClick={() => setEditing("new")}><Plus />Create private group</Button>}
    </aside>
    {!group ? <section className="hidden flex-1 flex-col items-center justify-center gap-3 p-6 text-center md:flex">
      <MessagesSquare className="size-9 text-muted-foreground" />
      <h2 className="text-lg font-semibold">Start a group discussion</h2>
      <p className="max-w-sm text-sm text-muted-foreground">Choose a group or create a private space for your agents. Each topic has its own thread.</p>
      <Button onClick={() => setEditing("new")}><Plus />Create group</Button>
    </section> : <section className="flex min-w-0 flex-1 flex-col">
      <div className="flex min-h-14 items-center gap-2 border-b border-border px-3">
        <Link to={destination()} className="p-1 md:hidden" aria-label="All groups"><ArrowLeft className="size-4" /></Link>
        <Hash className="size-4 shrink-0 text-muted-foreground" />
        <h1 className="truncate font-semibold">{group.name}</h1>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setEditing(group)}><Users />{group.agentIds.length} {group.agentIds.length === 1 ? "member" : "members"}<Settings2 /></Button>
      </div>
      {topics.error ? <p className="p-4 text-destructive" role="alert">{errorMessage(topics.error)}</p> :
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Topics" className={cn("flex w-full flex-col gap-1 overflow-y-auto border-r border-border p-2 lg:w-56 lg:shrink-0", topicId && "hidden lg:flex")}>
            <Button variant="outline" className="mb-2" asChild><Link to={destination(group.id, "new")}><MessageSquarePlus />New topic</Link></Button>
            {topics.data?.length === 0 && <p className="px-2 py-3 text-sm text-muted-foreground">No topics yet. Start one with a message.</p>}
            {topics.data?.map(t => <Link key={t.id} to={destination(group.id, t.id)}
              className={cn("rounded-md px-3 py-2 hover:bg-accent", t.id === topicId && "bg-accent")}>
              <div className="line-clamp-2 break-words text-sm font-medium [overflow-wrap:anywhere]">{t.title}</div>
              <div className="mt-1 text-xs text-muted-foreground">{time(t.updatedAt)}</div></Link>)}
          </nav>
          <div className={cn("min-w-0 flex-1 flex-col", topicId ? "flex" : "hidden lg:flex")}>
            {!topicId ? <div className="m-auto p-6 text-sm text-muted-foreground">Select a topic or start a new one.</div> :
              <Conversation key={group.id + ":" + topicId} group={group} agents={agents} api={api}
                topicId={topicId === "new" ? undefined : topicId} title={topic?.title} queryKey={[...key, group.id, topicId]} refresh={refresh} />}
          </div>
        </div>}
    </section>}
    {editing && <EditGroup value={editing} agents={agents} close={() => setEditing(null)} save={async (name, agentIds) => {
      const result = await api.save({ name, agentIds }, editing === "new" ? undefined : editing.id);
      await refresh();
      setEditing(null);
      if (editing === "new") navigate(destination(result.id, "new"));
    }} />}
  </div>;
}

function EditGroup({ value, agents, close, save }: {
  value: ChatGroup | "new"; agents: Agent[]; close: () => void; save: (name: string, ids: string[]) => Promise<void>;
}) {
  const [name, setName] = useState(value === "new" ? "" : value.name);
  const [ids, setIds] = useState(value === "new" ? [] : value.agentIds);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const candidates = agents.filter(a => !["terminated", "pending_approval"].includes(a.status)
    && a.name.toLowerCase().includes(query.toLowerCase()));
  return <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}><DialogContent>
    <DialogHeader><DialogTitle>{value === "new" ? "Create private group" : "Group settings"}</DialogTitle>
      <DialogDescription>Members can read the group’s history. Add only agents you trust with these messages.</DialogDescription></DialogHeader>
    <label className="space-y-2 text-sm">Group name<input autoFocus value={name} maxLength={64} onChange={e => setName(e.target.value)}
      className="block w-full rounded-md border border-border bg-background px-3 py-2" placeholder="e.g. Product design" /></label>
    <div className="flex items-center justify-between text-sm"><span>Choose members</span><span>{ids.length} / 12</span></div>
    <input aria-label="Search members" placeholder="Search agents" value={query} onChange={e => setQuery(e.target.value)} className="rounded-md border bg-background px-3 py-2 text-sm" />
    <div className="max-h-(--sz-turn-plan-list-max-h) overflow-y-auto">
      {candidates.map(a => <label key={a.id} className="flex cursor-pointer items-center gap-3 rounded-md p-2 text-sm hover:bg-muted">
        <input type="checkbox" checked={ids.includes(a.id)} disabled={!ids.includes(a.id) && ids.length >= 12} onChange={() => setIds(toggle(ids, a.id))} />
        <AgentAvatar agent={a} size={24} /><span className="truncate">{a.name}</span>
        {unavailable(a) && <span className="ml-auto text-xs text-muted-foreground">Unavailable</span>}
      </label>)}
      {!candidates.length && <p className="p-3 text-sm text-muted-foreground">No matching agents</p>}
      {ids.filter(id => !agents.some(a => a.id === id && !["terminated", "pending_approval"].includes(a.status))).map(id =>
        <Button key={id} variant="ghost" onClick={() => setIds(toggle(ids, id))}>Remove unavailable member</Button>)}
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <Button disabled={!name.trim() || busy || !ids.length} onClick={async () => {
      setBusy(true);
      try { await save(name.trim(), ids); } catch (err) { setError(errorMessage(err)); setBusy(false); }
    }}>{value === "new" ? "Create group" : "Save changes"}</Button>
  </DialogContent></Dialog>;
}

function Conversation({ api, group, agents, title, topicId, queryKey, refresh }: {
  api: ReturnType<typeof groupChatsApi>; group: ChatGroup; agents: Agent[]; title?: string; topicId?: string;
  queryKey: string[]; refresh: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const people = agents.filter(a => group.agentIds.includes(a.id));
  const byId = (id: string) => agents.find(a => a.id === id);
  const name = (id: string) => byId(id)?.name ?? "Former member";
  const messages = useQuery({ queryKey, queryFn: () => api.messages(group.id, topicId!), enabled: !!topicId,
    refetchInterval: q => q.state.data?.some(m => m.discussion?.active) ? 2500 : false });
  const active = messages.data?.find(m => m.discussion?.active);
  const [mode, setMode] = useState<ComposerMode>("chat");
  const [ids, setIds] = useState<string[]>([]);
  const [limit, setLimit] = useState(3);
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const nearEnd = useRef(true);
  useEffect(() => {
    if (nearEnd.current) bottom.current?.scrollIntoView({ block: "nearest" });
  }, [messages.data?.length]);
  const recipients = groupRecipients(group.agentIds, people, { mode, body, selected: ids, limit, active: !!active });
  const chosen = recipients.directed ? recipients.agentIds : [];
  const canSend = !!body.trim() && !busy && !recipients.warning && (!topicId || messages.isSuccess);
  const submit = async () => {
    if (!canSend) return;
    setError(""); setBusy(true);
    const data = { body: body.trim(), mode: recipients.mode, agentIds: recipients.agentIds, limit };
    const payload = JSON.stringify(data);
    if (request.current?.payload !== payload) request.current = { payload, id: crypto.randomUUID() };
    try {
      const result = await api.send(group.id, topicId, { ...data, requestId: request.current.id });
      request.current = null;
      setBody(""); setMode("chat"); setIds([]); nearEnd.current = true;
      await refresh();
      if (!topicId) navigate(destination(group.id, result.id), { replace: true });
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  };
  const stop = async () => {
    if (!active || !topicId) return;
    setBusy(true); setError("");
    try { await api.stop(group.id, topicId, active.id); }
    catch (e) { setError(errorMessage(e)); }
    finally { await refresh(); setBusy(false); }
  };
  return <>
    <div className="flex min-h-12 items-center gap-2 border-b border-border px-3">
      <Link to={destination(group.id)} aria-label="All topics" className="p-1 lg:hidden"><ArrowLeft className="size-4" /></Link>
      <h2 className="truncate text-sm font-medium">{topicId ? title ?? "Thread" : "New topic"}</h2>
      {active && <Button variant="outline" size="sm" className="ml-auto text-destructive" onClick={stop} disabled={busy}><Square />Stop discussion</Button>}
    </div>
    <div role="log" aria-label="Group messages" className="min-h-0 flex-1 overflow-auto overscroll-contain px-4 py-5"
      onScroll={event => { const el = event.currentTarget; nearEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90; }}>
      {!topicId && <div className="mx-auto max-w-lg py-6 text-center">
        <div className="mb-3 flex justify-center -space-x-1">{people.map(a => <AgentAvatar key={a.id} agent={a} size={32} />)}</div>
        <p className="font-medium">Start a topic</p>
        <p className="mt-1 text-sm text-muted-foreground">Everyone available gets your message by default. Select or @mention members to ask only them to reply.</p>
      </div>}
      {topicId && messages.isPending && <p role="status">Loading thread…</p>}
      {messages.error && <p role="alert" className="text-destructive">{errorMessage(messages.error)}</p>}
      {messages.data?.map(m => <article key={m.id} className="mx-auto mb-6 flex max-w-3xl gap-3">
        {m.agentId ? <AgentAvatar agent={byId(m.agentId)} name={name(m.agentId)} size={32} /> :
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-sm text-primary-foreground">Y</span>}
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-baseline gap-2"><strong className="text-sm">{m.agentId ? name(m.agentId) : "You"}</strong>
            <time className="text-xs text-muted-foreground">{time(m.createdAt)}</time></div>
          <MarkdownBody className="text-sm [overflow-wrap:anywhere]">{m.body}</MarkdownBody>
          {m.discussion && m.discussion.turns.length > 0 && <TurnStatus message={m} name={name} />}
        </div>
      </article>)}
      <div ref={bottom} />
    </div>
    <div className="mx-auto w-full max-w-3xl p-3 pt-0">
      {error && <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>}
      <div className="rounded-xl border border-border bg-background p-3 shadow-sm focus-within:border-ring">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="relative flex items-center gap-1">
            <select aria-label="Discussion mode" value={mode} disabled={busy}
              className="appearance-none rounded-md bg-muted py-1.5 pl-2 pr-6 font-medium"
              onChange={e => { setMode(e.target.value as ComposerMode); setIds([]); }}>
              {Object.entries(modes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select><ChevronDown className="pointer-events-none absolute right-1 size-3.5" />
          </label>
          {mode === "round" && <label><select aria-label="Number of turns" value={limit} disabled={busy} className="rounded border bg-background p-1"
            onChange={e => setLimit(Number(e.target.value))}>{Array.from({ length: 11 }, (_, i) => <option key={i} value={i + 2}>{i + 2}</option>)}</select> turns</label>}
          <span className="text-muted-foreground">{mode === "note" ? "Save to this thread without requesting replies." :
            mode === "round" ? "Members take turns in the order you select." :
            recipients.directed ? `Requesting replies from ${chosen.length} selected` :
            !recipients.warning ? `All available members (${recipients.agentIds.length}) will be asked to reply.` : null}</span>
        </div>
        {!active && mode !== "note" && <div className="mt-2 flex flex-wrap gap-1.5">
          {people.map(a => <button type="button" key={a.id} aria-pressed={chosen.includes(a.id)} disabled={busy || unavailable(a)}
            className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs transition-colors hover:bg-muted disabled:opacity-60",
              chosen.includes(a.id) && "border-primary bg-primary/10 text-foreground")}
            onClick={() => setIds(toggle(ids, a.id))}>
            {mode === "round" && chosen.includes(a.id) ? chosen.indexOf(a.id) + 1 + "." : "@"}{a.name}{unavailable(a) && " · Unavailable"}</button>)}
        </div>}
        {recipients.warning && <p role="status" className="mt-2 text-xs text-muted-foreground">{recipients.warning}</p>}
        <div className="mt-2 flex items-end gap-2">
          <textarea aria-label="Group message" placeholder={mode === "note" ? "Add a note…" : mode === "round" ? "Start a discussion…" : "Message everyone or @mention a member…"}
            className="min-h-14 min-w-0 flex-1 resize-none bg-transparent p-1 text-sm outline-none" disabled={busy} maxLength={8000}
            value={body} onChange={e => setBody(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } }} />
          <Button size="icon" aria-label={mode === "note" ? "Save note" : "Send message"} disabled={!canSend} onClick={submit}><ArrowUp /></Button>
        </div>
      </div>
    </div>
  </>;
}

function TurnStatus({ message, name }: { message: GroupMessage; name: (id: string) => string }) {
  const plan = message.discussion!;
  return <div className="mt-2 flex flex-wrap gap-1.5 text-xs text-muted-foreground">
    <span className="py-1">{discussionLabels[plan.mode]}</span>
    {plan.turns.map((turn, i) => <span key={i} className="rounded bg-muted px-2 py-1">
      {plan.mode === "round" && (i + 1) + ". "}{name(turn.agentId)} · {groupSystemMessage(turn.note, states[turn.state])}</span>)}
    {plan.stopped && <span className="basis-full">Discussion stopped. External agents may still be finishing their replies.</span>}
  </div>;
}
