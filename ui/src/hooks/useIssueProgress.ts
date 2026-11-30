import { useQuery } from "@tanstack/react-query";
import { PROGRESS_DOCUMENT_KEY } from "@paperclipai/shared";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import { usePageVisibility } from "@/lib/page-visibility";

/** Pass the same reference as useIssueDocuments; document live events invalidate this prefix. */
export function useIssueProgress(ref: string | null | undefined) {
  const { visible } = usePageVisibility();
  return useQuery({
    queryKey: [...queryKeys.issues.documents(ref ?? ""), PROGRESS_DOCUMENT_KEY],
    enabled: Boolean(ref) && !ref?.startsWith("chat:"),
    queryFn: () => issuesApi.getProgress(ref!),
    staleTime: 10000,
    retry: false,
    refetchInterval: query => visible && query.state.data?.tracks.some(track => track.live.state === "running" && track.watch)
      ? 15000 : false,
  });
}
