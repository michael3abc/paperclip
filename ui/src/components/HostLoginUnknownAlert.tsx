import { Button } from "@/components/ui/button";

// Names each company host whose sign-in status could not be read, so one
// unreachable host is not mistaken for the signed-in host whose quota is shown.
export function HostLoginUnknownAlert({ provider, listFailed, hosts, checking, onRecheck }: {
  provider: "Claude" | "Codex";
  listFailed: boolean;
  hosts: { id: string; label: string }[];
  checking: boolean;
  onRecheck: () => void;
}) {
  if (!listFailed && !hosts.length) return null;
  const message = listFailed
    ? `無法取得 ${provider} 主機清單。`
    : `無法確認 ${hosts.map(host => host.label).join("、")} 的 ${provider} 登入狀態；主機可能沒開或連不上。`;
  return <div className="flex flex-wrap items-center gap-2">
    <p role="alert" className="text-xs text-destructive">{message}</p>
    <Button size="sm" variant="ghost" disabled={checking} onClick={onRecheck}>{checking ? "檢查中…" : "重新檢查"}</Button>
  </div>;
}
