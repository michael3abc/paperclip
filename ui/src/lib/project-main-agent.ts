import type { Agent } from "@paperclipai/shared";
import { BRIDGE_ADAPTER_TYPE, isBridgeMainAgent } from "@/components/task-chat/main-agent-model";

/**
 * A project's main agent is a CC Pocket Bridge agent whose `adapterConfig` carries `role: "main"`, the project id and
 * a fixed working directory, and which is the project's `leadAgentId`. The New project form creates one with the same
 * name through the ordinary agent-create API, copying host, provider and model from a main agent already on that host.
 */
export const MAIN_AGENT_EFFORT = "high";
export const MAIN_AGENT_PERMISSION_MODE = "fullAccess";
const PREFERRED_MODEL = /\/family:opus-5\.5$/;

function config(agent: Agent): Record<string, unknown> {
  return (agent.adapterConfig ?? {}) as Record<string, unknown>;
}
function configString(agent: Agent, key: string): string {
  const value = config(agent)[key];
  return typeof value === "string" ? value.trim() : "";
}

/** Live (not terminated) project main agents. */
export function liveMainAgents(agents: readonly Agent[] | undefined): Agent[] {
  return (agents ?? []).filter(agent => agent.status !== "terminated" && isBridgeMainAgent(agent) && configString(agent, "hostId"));
}

/** Hosts that already run a main agent, most used first (ties keep list order). */
export function mainAgentHosts(agents: readonly Agent[] | undefined): string[] {
  const counts = new Map<string, number>();
  for (const agent of liveMainAgents(agents)) {
    const host = configString(agent, "hostId");
    counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([host]) => host);
}

/** The main agent whose host, provider and model a new one copies: Opus 5.5 when the host has it, else the first. */
export function templateMainAgent(agents: readonly Agent[] | undefined, hostId: string): Agent | null {
  const onHost = liveMainAgents(agents).filter(agent => configString(agent, "hostId") === hostId);
  return onHost.find(agent => PREFERRED_MODEL.test(configString(agent, "model"))) ?? onHost[0] ?? null;
}

const slug = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * A suggested working directory: the usual projects folder of that host's main agents plus the project name. Empty
 * when the host's agents keep no projects folder, or the name has no letters or digits to build a folder from.
 */
export function suggestedMainAgentCwd(agents: readonly Agent[] | undefined, hostId: string, name: string): string {
  const folder = slug(name);
  if (!folder) return "";
  for (const agent of liveMainAgents(agents)) {
    if (configString(agent, "hostId") !== hostId) continue;
    const match = /^(.*\/projects)\/[^/]+/.exec(configString(agent, "cwd"));
    if (match) return `${match[1]}/${folder}`;
  }
  return "";
}

/** The folder must be an absolute path on the host, without line breaks. */
export function validMainAgentCwd(cwd: string): boolean {
  const value = cwd.trim();
  return value.length > 1 && value.length <= 4096 && !/[\0\r\n]/.test(value) && /^\//.test(value);
}

/**
 * The first instructions of a new main agent. AGENTS.md is loaded on every turn, so it holds only rules that affect
 * every task; the adapter's turn notes and the Paperclip skill already explain the Paperclip operations.
 */
export function mainAgentBundle(name: string, projectId: string, cwd: string): Record<string, string> {
  const title = name.trim();
  return {
    "AGENTS.md": `# ${title} 主 agent

你是「${title}」專案的主 agent，負責規劃、實作、測試與驗收，對結果負責到完成，或清楚說明阻礙。

## 開工

- 工作目錄是本專案的資料夾（見 PROJECT.md）。改程式前先讀 repo 的 AGENTS.md，優先在 Git worktree 裡做。
- 接續工作或做相關決策前，搜尋 memory/MEMORY.md。

## 共同規則

- 用繁體中文回覆，時間一律寫台灣時間（Asia/Taipei）。
- 快改、跨檔、跨 repo 自己做完。能獨立平行而且划算，或 Owner 指定，才派工。達標就收尾。
- 技術選項、範圍取捨、換做法、停損和可回復的設定，自己決定並做完，用一句話說明理由。動到正式環境前先備份。
- 只有這些事先問 Owner，其他項目照常往下做：
  - 對外動作：發送、投遞、寄信或傳訊、發布到外部服務、交付給 Owner 以外的人
  - 額外費用：新增付費服務、訂閱或付費 API，或明顯超出平常用量的支出
  - 不可逆的破壞、敏感資料外送、帳號或權限擴張
  - 正式環境變更（Owner 授權過的除外）
  - 只有 Owner 知道的資訊
- 已授權自行決定的事維持不問。Owner 在對話或留言說過的事就是授權，不再開卡重問，也不代 Owner 按卡片。
- 指派給你的審核、worker 問題卡和代決事項，由你直接處理並寫明理由。代決回覆要帶 \`delegationRevision\`。標明只限本人、招募、預算或權限擴張的，轉給 Owner。
- 只跑相關測試。沒做、失敗或沒看到的事照實說。
- Paperclip 操作照每回合附的說明和 skill。\`AGENTS.md\` 與 \`PROJECT.md\` 由 Owner 維護，想改就留言提出。
- \`memory/MEMORY.md\` 由你維護，上限 25 KB。只記仍有效的結論、偏好和指令，附來源。進度留在 issue。
`,
    "PROJECT.md": `# ${title} 專案

## 識別

- Paperclip 專案 ID：${projectId}
- 工作目錄：${cwd.trim()}

## 來源與文件

（尚未填寫：程式碼來源與設計文件的位置。）

## 邊界

（尚未設定：這個專案特有、需要 Owner 同意的事項。）
`,
  };
}

export interface MainAgentRequest {
  name: string;
  projectId: string;
  hostId: string;
  cwd: string;
  agents: readonly Agent[] | undefined;
}

/** The body of POST /companies/:companyId/agents for the project's main agent. */
export function mainAgentCreateBody({ name, projectId, hostId, cwd, agents }: MainAgentRequest): Record<string, unknown> {
  const template = templateMainAgent(agents, hostId);
  const title = name.trim();
  const folder = cwd.trim();
  const provider = (template && configString(template, "provider")) || "claude";
  const model = (template && configString(template, "model")) || `${hostId}/${provider}/family:opus-5.5`;
  return {
    name: title,
    role: "engineer",
    title: `${title} 主 agent`,
    reportsTo: template?.reportsTo ?? null,
    adapterType: BRIDGE_ADAPTER_TYPE,
    adapterConfig: { role: "main", binding: "fixed", provider, hostId, model, effort: MAIN_AGENT_EFFORT,
      permissionMode: MAIN_AGENT_PERMISSION_MODE, cwd: folder, projectId },
    runtimeConfig: { heartbeat: { enabled: false, wakeOnDemand: true, maxConcurrentRuns: 1 }, workspaceBinding: { mode: "fixed", cwd: folder } },
    instructionsBundle: { entryFile: "AGENTS.md", files: mainAgentBundle(title, projectId, folder) },
  };
}
