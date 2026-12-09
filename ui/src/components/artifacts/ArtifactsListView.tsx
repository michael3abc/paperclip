import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CompanyArtifact, CompanyArtifactGroup } from "@paperclipai/shared";
import { artifactsApi, type ArtifactKindFilter } from "@/api/artifacts";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { ArtifactList, ArtifactListRow, ArtifactTaskListRow, subjectFromCompanyArtifact } from "@/components/artifacts/v1";
import { queryKeys } from "@/lib/queryKeys";
import { artifactFileLink } from "@/lib/artifact-file-link";

const GROUP_ARTIFACT_LIMIT = 100;

const keyOf = (artifact: CompanyArtifact) => `${artifact.source}:${artifact.id}`;

function TaskGroup({ companyId, group, kind, query }: { companyId: string; group: CompanyArtifactGroup; kind: ArtifactKindFilter; query: string }) {
  const [expanded, setExpanded] = useState(false);
  const groupIssueId = group.issue?.id;
  const groupProjectId = group.groupBy === "project" ? group.project?.id ?? "none" : undefined;
  const children = useQuery({
    queryKey: [...queryKeys.artifacts.list(companyId, kind, query, group.groupBy, groupIssueId, true, groupProjectId), "list-group"],
    queryFn: () => artifactsApi.list(companyId, { kind, q: query || undefined, groupBy: group.groupBy, groupIssueId, groupProjectId, mediaOnly: true, limit: GROUP_ARTIFACT_LIMIT }),
    enabled: expanded,
  });
  const view = useQueryView(children);
  const artifacts = children.data?.artifacts ?? group.previewArtifacts;
  return (
    <ArtifactTaskListRow
      identifier={group.issue?.identifier}
      title={group.title}
      count={group.count}
      updatedAt={group.updatedAt}
      expanded={expanded}
      onToggle={() => setExpanded((open) => !open)}
    >
      {artifacts.map((artifact) => (
        <ArtifactListRow key={keyOf(artifact)} nested subject={subjectFromCompanyArtifact(artifact)} to={artifact.href} file={artifactFileLink(artifact)} />
      ))}
      {view.kind === "error" ? (
        <li className="py-2 pl-18 pr-3">
          <QueryErrorState error={children.error} action="load this group's artifacts" onRetry={view.retry} retrying={view.isFetching} />
        </li>
      ) : children.isFetching && !children.data ? (
        <li className="py-2 pl-18 text-xs text-muted-foreground" role="status">Loading artifacts…</li>
      ) : null}
    </ArtifactTaskListRow>
  );
}

export function ArtifactsListView({
  companyId,
  groups,
  artifacts,
  kind,
  query,
}: {
  companyId: string;
  groups: CompanyArtifactGroup[] | null;
  artifacts: CompanyArtifact[];
  kind: ArtifactKindFilter;
  query: string;
}) {
  if (groups) {
    return (
      <ArtifactList>
        {groups.map((group) => {
          const only = group.groupBy !== "project" && group.count === 1 ? group.previewArtifacts[0] : undefined;
          if (only) return <ArtifactListRow key={group.id} subject={subjectFromCompanyArtifact(only)} to={only.href} file={artifactFileLink(only)} />;
          return <TaskGroup key={group.id} companyId={companyId} group={group} kind={kind} query={query} />;
        })}
      </ArtifactList>
    );
  }
  return (
    <ArtifactList>
      {artifacts.map((artifact) => (
        <ArtifactListRow key={keyOf(artifact)} subject={subjectFromCompanyArtifact(artifact)} to={artifact.href} file={artifactFileLink(artifact)} />
      ))}
    </ArtifactList>
  );
}
