import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { TASK_BROWSER_PROFILE_LIMIT, taskBrowserProfileKey, type TaskBrowserAgentProfile } from "@paperclipai/shared";
import { accessApi } from "../api/access";
import { taskBrowserApi } from "../api/task-browser";
import { queryKeys } from "../lib/queryKeys";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/select";

export function TaskBrowserProfileSettings({ companyId, value, onChange, disabled }: {
  companyId: string;
  value: TaskBrowserAgentProfile[] | undefined;
  onChange: (profiles: TaskBrowserAgentProfile[] | undefined) => void;
  disabled?: boolean;
}) {
  const { data: board } = useQuery({ queryKey: queryKeys.access.currentBoardAccess, queryFn: accessApi.getCurrentBoardAccess });
  const allowed = !!board && (board.source === "local_implicit" || board.companyIds.includes(companyId));
  const discovery = useQuery({ queryKey: ["task-browser", "profile-choices", companyId],
    queryFn: () => taskBrowserApi.profiles(companyId), enabled: allowed, retry: false });
  if (!allowed || discovery.data === null || (discovery.isPending && !value)) return null;

  const choices = new Map(discovery.data?.profiles.map(choice => [taskBrowserProfileKey(choice), choice]));
  const selected = new Set(value?.map(taskBrowserProfileKey));
  const label = (profile: TaskBrowserAgentProfile) => {
    const name = choices.get(taskBrowserProfileKey(profile))?.label ?? profile.chromeProfile;
    return name && name !== profile.profile ? `${profile.profile} · ${name}` : profile.profile;
  };
  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-2">
      <legend className="text-sm font-medium">瀏覽器設定檔</legend>
      <NativeSelect aria-label="瀏覽器設定檔" value={value === undefined ? "" : value.length === 0 ? ":temporary" : ":add"}
        onChange={event => {
          const key = event.currentTarget.value;
          if (key === "") onChange(undefined);
          else if (key === ":temporary") onChange([]);
          else {
            const choice = choices.get(key);
            if (choice && !selected.has(key)) {
              const { profile, chromeProfile } = choice;
              onChange([...(value ?? []), { profile, ...(chromeProfile ? { chromeProfile } : {}) }]);
            }
          }
        }}>
        {value?.length ? <option value=":add" disabled>新增允許的設定檔</option> : null}
        <option value="">沿用主機預設</option>
        <option value=":temporary">只用臨時瀏覽器</option>
        <optgroup label="允許使用的設定檔" disabled={(value?.length ?? 0) >= TASK_BROWSER_PROFILE_LIMIT}>
          {[...choices].filter(([key]) => !selected.has(key)).map(([key, choice]) => (
            <option key={key} value={key}>{label(choice)}</option>
          ))}
        </optgroup>
      </NativeSelect>
      {discovery.isError ? <p role="alert" className="text-sm text-destructive">無法讀取瀏覽器設定檔。</p> : null}
      {value?.length ? <ul className="flex flex-col gap-1">
        {value.map((profile, index) => <li className="flex items-center justify-between gap-2 text-sm" key={taskBrowserProfileKey(profile)}>
          <span className="break-all">{label(profile)}</span>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={`移除 ${label(profile)}`}
            onClick={() => onChange(value.filter((_, i) => i !== index))}><X aria-hidden="true" /></Button>
        </li>)}
      </ul> : null}
    </fieldset>
  );
}
