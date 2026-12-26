import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ListPlus } from "lucide-react";
import { useAccountIdentity } from "@/api/companies-query";
import { issuesApi } from "@/api/issues";
import { useDialogActions } from "@/context/DialogContext";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { createIssueDetailPath } from "@/lib/issueDetailBreadcrumb";
import { queryKeys } from "@/lib/queryKeys";
import { Link } from "@/lib/router";
import { taskStatusIconProps } from "@/lib/task-status-presentation";
import { StatusIcon } from "../StatusIcon";
import { orbitGroups, orbitStatuses, shortSubject } from "./tasks";

/** Recent board rows share the conversation's single scroll viewport.
 * An actionable handoff already has a row there, including its controls. */
export function OrbitTasks({ companyId, agentId, represented }: {
  companyId: string;
  agentId: string;
  represented?: ReadonlySet<string>;
}) {
  const { current, userId, failed } = useAccountIdentity();
  const { openNewIssue } = useDialogActions();
  const tasks = useQuery({
    queryKey: [...queryKeys.issues.listParticipatedByAgent(companyId, agentId), "orbit", userId],
    enabled: current && !!userId && !!agentId,
    queryFn: ({ signal }) =>
      issuesApi.listCompact(
        companyId,
        {
          projection: "rows",
          participantAgentId: agentId,
          status: orbitStatuses,
          sortField: "updated",
          sortDir: "desc",
          includeAgentCreatedTasks: true,
          limit: 48,
        },
        { signal },
      ),
    staleTime: 30_000,
  });
  // Do not expose another account's cached titles during a session transition.
  const rows = current && userId && agentId && !tasks.isPlaceholderData && !tasks.isError ? (tasks.data ?? []) : [];
  const groups = orbitGroups(companyId, rows.filter(row =>
    !represented?.has(row.id) && !(row.identifier && represented?.has(row.identifier))
  ));
  const shown = groups.reduce((n, group) => n + group.items.length, 0);
  return (
    <section className={"orbit-tasks " + ANALYTICS_MASK_CLASS} aria-label="近期參與">
      <div className="orbit-tools">
        <strong>近期參與</strong>
        {shown > 0 && <span aria-label={"顯示 " + shown + " 項"}>{shown}</span>}
        {current && userId && <button type="button" onClick={() => openNewIssue({ assigneeAgentId: agentId })} title="新增任務" aria-label="新增任務">
          <ListPlus size={17} />
        </button>}
      </div>
      <div className="orbit-list">
        {failed ? (
          <span role="status">無法讀取帳戶</span>
        ) : !current || tasks.isPending || tasks.isPlaceholderData ? (
          <span role="status">載入任務中…</span>
        ) : tasks.isError ? (
          <button type="button" onClick={() => void tasks.refetch()}>
            無法載入任務，重試
          </button>
        ) : !shown ? (
          <span role="status">{represented?.size ? "沒有其他待辦任務" : "目前沒有待辦任務"}</span>
        ) : (
          groups.map(({ label, items }) => (
            <section key={label}>
              <h3>{label}</h3>
              {items.map((task) => (
                <Link
                  className="orbit-item"
                  key={task.id}
                  to={createIssueDetailPath(task.identifier ?? task.id)}
                  title={task.title}
                  aria-label={[task.identifier, task.title].filter(Boolean).join(" ")}
                >
                  <StatusIcon {...taskStatusIconProps(task)} />
                  <span>{shortSubject(task.title)}</span>
                  <small>{task.identifier}</small>
                </Link>
              ))}
            </section>
          ))
        )}
      </div>
      <Link className="orbit-all" disableIssueQuicklook to={"/issues/all?participantAgentId=" + encodeURIComponent(agentId)}>
        全部參與任務 <ArrowUpRight size={15} />
      </Link>
    </section>
  );
}
