import { ChevronRight, FolderOpen, Inbox, ListChecks } from "lucide-react";
import { useAccountIdentity, useAccountSessionQuery } from "@/api/companies-query";
import { Link } from "@/lib/router";
import { AgentAvatar, type AvatarAgent } from "../AgentAvatar";

export function OrbitWelcome({ agent }: { agent?: AvatarAgent }) {
  const { current } = useAccountIdentity();
  const { data } = useAccountSessionQuery();
  const name = current && data?.user.name?.trim();
  const hour = new Date().getHours();
  const greeting = hour < 5 || hour >= 18 ? "晚上好" : hour < 12 ? "早安" : "午安";
  return (
    <div className="orbit-welcome">
      {agent && <AgentAvatar agent={agent} size={128} label={agent.name} className="orbit-agent" />}
      <h2>
        {greeting}
        {name ? "，" + name : ""}
      </h2>
      <Link disableIssueQuicklook to={agent?.id ? "/issues/active?participantAgentId=" + encodeURIComponent(agent.id) : "/issues/active"}>
        查看進行中的任務 <ChevronRight size={14} />
      </Link>
    </div>
  );
}

export function OrbitShortcuts({ coordinator }: { coordinator: boolean }) {
  return (
    <nav className="orbit-shortcuts" aria-label="工作捷徑">
      <Link disableIssueQuicklook to="/issues/recent">
        <ListChecks size={15} /> 最近進度
      </Link>
      <Link to={coordinator ? "/decisions" : "/inbox"}>
        <Inbox size={15} /> 查看待確認
      </Link>
      <Link to="/artifacts">
        <FolderOpen size={15} /> 最近的檔案
      </Link>
    </nav>
  );
}
