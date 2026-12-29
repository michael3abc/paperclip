import { useState } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Company } from "@paperclipai/shared";
import { pushApi } from "@/api/push";
import { detachInflightGet } from "@/api/client";
import { agentsApi } from "@/api/agents";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Button } from "@/components/ui/button";

export function PushMuteSettings({ userId, companyId, companies }: {
  userId: string; companyId: string | null; companies: Pick<Company, "id" | "name">[];
}) {
  const client = useQueryClient();
  const [selection, setSelection] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const selected = companies.find(c => c.id === (selection ?? companyId))?.id ?? companies[0]?.id ?? null;
  const key = ["push-mutes", userId];
  const queries = useQueries({ queries: companies.map(company => ({
    queryKey: [...key, company.id], retry: false,
    queryFn: async () => {
      const result = await pushApi.mutes(company.id);
      if (result.userId !== userId) throw new Error("帳號已變更，請重新整理通知設定。");
      return result;
    },
  })) });
  const agents = useQuery({ queryKey: ["push-mute-agents", userId, selected],
    queryFn: () => {
      detachInflightGet(`/companies/${selected!}/agents`);
      return agentsApi.list(selected!);
    }, enabled: !!selected, retry: false });
  const action = useMutation({ retry: false,
    mutationFn: ({ companyId: scope, agentId, muted }: { companyId: string; agentId: string | null; muted: boolean }) =>
      pushApi.mute(scope, userId, agentId, muted),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: key }); },
  });
  const current = queries[companies.findIndex(c => c.id === selected)];
  const error = action.error ?? queries.find(q => q.error)?.error ?? agents.error;
  const visible = agents.data?.filter(a => a.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase()));
  return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">勾選要接收通知的公司和 Agent。切換公司或縮小視窗後，已啟用的通知仍會送到此帳號的訂閱裝置。Inbox、任務頁與 Chat 照常顯示。關閉期間不補送，測試通知不受這些選項影響。</p>
    {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
      <span>{error.message}</span>
      <Button size="sm" variant="ghost" onClick={() => {
        void client.invalidateQueries({ queryKey: key });
        if (agents.error) void agents.refetch();
      }}>重新讀取通知設定</Button>
    </div>}
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">公司 · 啟用通知</legend>
      {!companies.length && <p className="text-sm text-muted-foreground">目前沒有可設定的公司。</p>}
      {companies.map((company, index) => <div key={company.id} className="text-sm">
        {queries[index].data ? <label className="flex items-center gap-2">
          <input type="checkbox" aria-label={`啟用公司通知 ${company.name}`} checked={!queries[index].data.companyMuted}
            disabled={action.isPending || queries[index].isFetching} onChange={e => action.mutate({ companyId: company.id, agentId: null, muted: !e.target.checked })} />
          {company.name}
        </label> : <span>{company.name} · {queries[index].error ? "通知設定讀取失敗" : "讀取中…"}</span>}
      </div>)}
    </fieldset>
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Agent · 啟用通知</legend>
      <label className="flex flex-wrap items-center gap-2 text-sm">公司
        <NativeSelect aria-label="Agent 通知公司" value={selected ?? ""} disabled={!companies.length || action.isPending}
          onChange={e => { setSelection(e.target.value); setFilter(""); }}>
          {companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}
        </NativeSelect>
      </label>
      <Input aria-label="篩選 agent" placeholder="依 agent 名稱篩選" value={filter} onChange={e => setFilter(e.target.value)} />
      {current?.data?.companyMuted && <p className="text-sm text-muted-foreground">這間公司的通知已關閉。重新勾選公司後，下方已勾選的 Agent 才會送出通知。</p>}
      {selected && agents.isPending && <p role="status" className="text-sm text-muted-foreground">讀取 agent…</p>}
      {current?.data && visible && <ul className="max-h-64 space-y-2 overflow-y-auto">{visible.map(agent => <li key={agent.id}>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" aria-label={`啟用 Agent 通知 ${agent.name}`}
          checked={!current.data.agentIds.includes(agent.id)} disabled={action.isPending || current.isFetching}
          onChange={e => action.mutate({ companyId: selected!, agentId: agent.id, muted: !e.target.checked })} />{agent.name}</label>
      </li>)}</ul>}
      {current?.data && visible?.length === 0 && <p className="text-sm text-muted-foreground">沒有符合的 agent。</p>}
    </fieldset>
  </div>;
}
