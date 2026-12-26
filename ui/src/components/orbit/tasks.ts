import type { CompactIssue } from "@paperclipai/shared";

const groups = [
  { label: "進行中", statuses: ["in_progress"] },
  { label: "待確認", statuses: ["in_review", "blocked"] },
  { label: "待處理", statuses: ["todo"] },
];

export const orbitStatuses = groups.flatMap((group) => group.statuses).join(",");

export function orbitGroups(companyId: string, tasks: CompactIssue[]) {
  const visible = tasks.filter(
    (task) => task.companyId === companyId && task.scope !== "chat" && task.scope !== "channel",
  );
  return groups
    .map(({ label, statuses }) => ({
      label,
      items: visible.filter((task) => statuses.includes(task.status)).slice(0, 2),
    }))
    .filter((group) => group.items.length);
}

export function shortSubject(title: string) {
  const full = title.replace(/\s+/g, " ").trim();
  const [lead] = full.split(/[，。；！？]|[;!?]\s+|\s+[—–|]\s+/u);
  const text = lead.length >= 5 ? lead : full;
  const chars = Array.from(text);
  return chars.length > 28 ? chars.slice(0, 27).join("").trimEnd() + "…" : text;
}
