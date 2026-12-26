import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Plus } from "lucide-react";
import { useAccountIdentity } from "@/api/companies-query";
import { issuesApi } from "@/api/issues";
import { useDialogActions } from "@/context/DialogContext";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { createIssueDetailPath } from "@/lib/issueDetailBreadcrumb";
import { queryKeys } from "@/lib/queryKeys";
import { Link } from "@/lib/router";
import { taskStatusIconProps } from "@/lib/task-status-presentation";
import { StatusIcon } from "../StatusIcon";
import { OrbitAppearance } from "./OrbitAppearance";
import { orbitGroups, orbitStatuses, shortSubject } from "./tasks";

export function OrbitRail({ companyId }: { companyId: string }) {
  const { current, userId, failed } = useAccountIdentity();
  const { openNewIssue } = useDialogActions();
  const tasks = useQuery({
    queryKey: [...queryKeys.issues.list(companyId), "orbit", userId],
    enabled: current && !!userId,
    queryFn: ({ signal }) =>
      issuesApi.listCompact(
        companyId,
        {
          projection: "rows",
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
  const groups = orbitGroups(companyId, current && userId && !tasks.isError ? (tasks.data ?? []) : []);
  const shown = groups.reduce((n, group) => n + group.items.length, 0);
  return (
    <aside className={"orbit-rail " + ANALYTICS_MASK_CLASS} aria-label="近期任務">
      <div className="orbit-tools">
        <strong>Tasks</strong>
        {shown > 0 && <span aria-label={"顯示 " + shown + " 項"}>{shown}</span>}
        {current && userId && <OrbitAppearance key={userId} userId={userId} />}
        <button type="button" onClick={() => openNewIssue()} title="新增任務" aria-label="新增任務">
          <Plus size={17} />
        </button>
      </div>
      <div className="orbit-list">
        {failed ? (
          <span role="status">無法讀取帳戶</span>
        ) : !current || tasks.isPending ? (
          <span role="status">載入任務中…</span>
        ) : tasks.isError ? (
          <button type="button" onClick={() => void tasks.refetch()}>
            無法載入任務，重試
          </button>
        ) : !shown ? (
          <span role="status">目前沒有待辦任務</span>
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
      <Link className="orbit-all" disableIssueQuicklook to="/issues/all">
        所有任務 <ArrowUpRight size={15} />
      </Link>
    </aside>
  );
}
