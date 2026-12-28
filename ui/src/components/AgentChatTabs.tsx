import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Settings, X } from "lucide-react";
import { agentChatPath, agentChatSlotLimit, isMultiChatAgent, type Agent, type Issue } from "@paperclipai/shared";
import { agentChatsApi } from "@/api/agentChats";
import { heartbeatsApi } from "@/api/heartbeats";
import { useAgentChatNavigation } from "@/hooks/useAgentChatNavigation";
import { Link, useNavigate } from "@/lib/router";
import { agentRouteRef, cn } from "@/lib/utils";
import { agentDetailHref } from "@/pages/agent-detail-navigation";
import { queryKeys } from "@/lib/queryKeys";
import { prefetchIssueDetailForNavigation } from "@/lib/issueDetailCache";
import { recordAgentChatVisit } from "@/lib/recent-agent-chats";
import { CoordinatorAgentSwitcher } from "./CoordinatorAgentSwitcher";
import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";

// Draft tabs contain no saved task. Keep them across route switches within this page session.
const drafts = new Map<string, readonly number[]>();
const listeners = new Set<() => void>();
const EMPTY: readonly number[] = [];
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
function changeDraft(scope: string, slot: number, add: boolean) {
  const previous = drafts.get(scope) ?? EMPTY;
  const next = add ? [...new Set([...previous, slot])] : previous.filter(item => item !== slot);
  if (next.length === previous.length) return;
  drafts.set(scope, next);
  listeners.forEach(fn => fn());
}

export function AgentChatHeader(props: { agent: Agent; currentSlot: number; currentIssue?: Issue | null; showSettings?: boolean }) {
  return <div className="flex min-w-0 max-w-full items-center gap-2 normal-case tracking-normal">
    <div className="min-w-0 max-w-32 shrink-0 sm:max-w-64"><CoordinatorAgentSwitcher agent={props.agent} /></div>
    <AgentChatTabs {...props} />
    {props.showSettings && <Button variant="ghost" size="icon-xs" className="shrink-0" asChild aria-label={`Configure ${props.agent.name}`}><Link to={agentDetailHref(props.agent.id, "runtime")}><Settings /></Link></Button>}
  </div>;
}

export function AgentChatTabs(props: { agent: Agent; currentSlot: number; currentIssue?: Issue | null }) {
  return isMultiChatAgent(props.agent) ? <MainChatTabs {...props} /> : null;
}
function MainChatTabs({ agent, currentSlot, currentIssue }: { agent: Agent; currentSlot: number; currentIssue?: Issue | null }) {
  const { companyId, userId, chats } = useAgentChatNavigation();
  const navRef = useRef<HTMLElement>(null);
  const scope = `${companyId}:${userId}:${agent.id}`;
  const draftSlots = useSyncExternalStore(subscribe, () => drafts.get(scope) ?? EMPTY, () => EMPTY);
  const [closing, setClosing] = useState<number | null>(null);
  const client = useQueryClient();
  // Sidebar/IssueDetail already maintain this feed. A conversation can still
  // be active after its last run finished (for example, after a follow-up).
  const { data: liveRuns } = useQuery({
    queryKey: queryKeys.liveRuns(agent.companyId),
    queryFn: () => heartbeatsApi.liveRunsForCompany(agent.companyId),
    enabled: false,
  });
  const navigate = useNavigate();
  const saved = (chats.data ?? []).filter(chat => chat.conversationAgentId === agent.id);
  if (currentIssue?.conversationAgentId === agent.id && currentIssue.conversationUserId !== "draft" && !saved.some(chat => chat.id === currentIssue.id)) saved.push(currentIssue);
  const slots = [...new Set([1, currentSlot, ...draftSlots, ...saved.map(chat => chat.conversationSlot ?? 1)])].sort((a, b) => a - b);
  const limit = agentChatSlotLimit(agent);
  const nextSlot = slots.length < limit ? Array.from({ length: limit - 1 }, (_, i) => i + 2).find(slot => !slots.includes(slot)) : undefined;
  useEffect(() => {
    for (const chat of saved) changeDraft(scope, chat.conversationSlot ?? 1, false);
    if (currentSlot > 1 && chats.isSuccess && !saved.some(chat => chat.conversationSlot === currentSlot)) changeDraft(scope, currentSlot, true);
  }, [scope, currentSlot, chats.data, chats.isSuccess, currentIssue?.id]);
  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector('[aria-current="page"]')?.parentElement;
    if (!nav || !active) return;
    const outer = nav.getBoundingClientRect(), inner = active.getBoundingClientRect();
    if (inner.right > outer.right) nav.scrollLeft += inner.right - outer.right;
    else if (inner.left < outer.left) nav.scrollLeft -= outer.left - inner.left;
  }, [currentSlot, chats.data, draftSlots]);
  const close = useMutation({
    mutationFn: async (slot: number) => {
      const existing = saved.find(chat => chat.conversationSlot === slot);
      if (existing) await agentChatsApi.close(agent.companyId, agent.id, slot);
      changeDraft(scope, slot, false);
      if (existing) {
        client.setQueryData<Issue[]>(queryKeys.agentChats.list(companyId, userId), previous => previous?.filter(chat => chat.id !== existing.id));
        client.removeQueries({ queryKey: queryKeys.agentChats.detail(companyId, userId, agent.id, slot) });
        void client.invalidateQueries({ queryKey: queryKeys.issues.detail(existing.id) });
      }
      void client.invalidateQueries({ queryKey: queryKeys.agentChats.list(companyId, userId) });
      if (currentSlot === slot) {
        const first = saved.find(chat => (chat.conversationSlot ?? 1) === 1);
        recordAgentChatVisit(agent.companyId, userId, agent.id, first?.id ?? null, 1);
        navigate(agentChatPath(agentRouteRef(agent)));
      }
    },
    onSuccess: () => setClosing(null),
  });
  if (limit === 1 && slots.length === 1) return null;
  const error = close.error ?? chats.error;
  return <>
    <nav ref={navRef} aria-label="Chat 分頁" className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain py-1">
      {slots.map(slot => {
        const chat = saved.find(item => (item.conversationSlot ?? 1) === slot);
        const busy = chat && (["queued", "running", "scheduled_retry"].includes(chat.activeRun?.status ?? "")
          || liveRuns?.some(run => run.issueId === chat.id && run.agentId === agent.id
            && ["queued", "running", "scheduled_retry"].includes(run.status)));
        const reason = chat?.conversationCloseDisabledReason ?? (busy ? "此 Chat 有排隊或執行中的 run，請先按 Stop。" : chat?.hasLiveChildTasks ? "此 Chat 交辦的 task 尚未結束。" : null);
        return <div key={slot} className={cn("flex shrink-0 items-center gap-1 rounded-md", slot === currentSlot ? "bg-accent text-accent-foreground" : "text-muted-foreground")}>
          <Link to={agentChatPath(agentRouteRef(agent), slot)} aria-current={slot === currentSlot ? "page" : undefined}
            onPointerEnter={() => { if (chat) void prefetchIssueDetailForNavigation(client, chat.id, { issue: chat, history: true }); }}
            onFocus={() => { if (chat) void prefetchIssueDetailForNavigation(client, chat.id, { issue: chat, history: true }); }}
            onClick={() => { if (chat) void prefetchIssueDetailForNavigation(client, chat.id, { issue: chat, history: true }); }}
            onPointerDown={() => { if (chat) void prefetchIssueDetailForNavigation(client, chat.id, { issue: chat, history: true }); }}
            title={chat?.title ?? `Chat ${slot}`} className="flex items-center gap-1 rounded-md px-2 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {busy && <Loader2 aria-label="執行中" className="size-3 animate-spin motion-reduce:animate-none" />}
            <span className="whitespace-nowrap"><span className="orbit-chat-prefix">Chat </span>{slot}</span>
            {chat?.isUnreadForMe && <span aria-label="未讀訊息" className="size-1.5 rounded-full bg-primary" />}
          </Link>
          {slot > 1 && <Tooltip><TooltipTrigger asChild><span title={reason ?? undefined} tabIndex={reason ? 0 : undefined}>
            <Button variant="ghost" size="icon-xs" aria-label={`關閉 Chat ${slot}`} disabled={!!reason || close.isPending || !chats.isSuccess}
              onClick={() => { close.reset(); setClosing(slot); }}><X className="size-3" /></Button>
          </span></TooltipTrigger><TooltipContent>{reason ?? `關閉 Chat ${slot}`}</TooltipContent></Tooltip>}
        </div>;
      })}
      {nextSlot !== undefined && <Button variant="ghost" size="icon-sm" className="shrink-0" aria-label="新增 Chat" disabled={!chats.isSuccess}
        onClick={() => { changeDraft(scope, nextSlot, true); navigate(agentChatPath(agentRouteRef(agent), nextSlot)); }}><Plus className="size-4" /></Button>}
      {error && <span role="alert" className="shrink-0 text-xs text-destructive">{error instanceof Error ? error.message : "無法讀取 Chat"}</span>}
    </nav>
    <AlertDialog open={closing !== null} onOpenChange={open => { if (!open && !close.isPending) setClosing(null); }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>關閉 Chat {closing}？</AlertDialogTitle>
        <AlertDialogDescription>紀錄會保留成一般已完成的 task，可從 Tasks 找到。</AlertDialogDescription></AlertDialogHeader>
        {close.error && <p role="alert" className="text-sm text-destructive">{close.error.message}</p>}
        <AlertDialogFooter><AlertDialogCancel disabled={close.isPending}>取消</AlertDialogCancel>
          <AlertDialogAction disabled={close.isPending} onClick={event => { event.preventDefault(); if (closing !== null) close.mutate(closing); }}>關閉 Chat</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}
