import { createContext, useContext, useEffect } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { instanceExperimentalSettingsSchema, type Agent } from "@paperclipai/shared";
import { AgentChatHeader } from "@/components/AgentChatTabs";
import { CoordinatorPresentation } from "@/components/coordinator/CoordinatorPresentation";
import { BreadcrumbBar } from "@/components/BreadcrumbBar";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { useAgentChatNavigation } from "@/hooks/useAgentChatNavigation";
import { useLocation } from "@/lib/router";
import { agentChatDraft } from "@/lib/agent-chat-draft";
import { storybookAgents } from "../../fixtures/paperclipData";
import { prepareFixtureApi } from "../../support/capability-gaps/api";

const ClassicContext = createContext(false);
const main = { ...storybookAgents[0]!, name: "Paperclip", urlKey: "paperclip", adapterType: "ccpocket_bridge", adapterConfig: { role: "main" }, runtimeConfig: { heartbeat: { maxConcurrentRuns: 4 } } } as Agent;
function prepare(classic: boolean, limit: number) {
  const agent = { ...main, runtimeConfig: { heartbeat: { maxConcurrentRuns: limit } } };
  let chats = [1, 2, 3].map(slot => ({ ...agentChatDraft(agent, "standard", slot), id: `main-chat-${slot}`, conversationUserId: "user-board", title: ["", "Release planning", "Review work", "Research"][slot]!,
    conversationState: slot === 2 ? "active" as const : "waiting" as const, isUnreadForMe: slot === 3,
    conversationCloseDisabledReason: slot === 2 ? "此 Chat 有排隊或執行中的 run，請先按 Stop。" : null }));
  return prepareFixtureApi([
    { path: "/api/workspace-preferences/me", read: () => ({ userId: "user-board", coordinatorWorkspaceEnabled: !classic, timeZone: "UTC", updatedAt: null }) },
    { path: `/api/companies/${main.companyId}/agents`, read: () => [agent] },
    { path: "/api/instance/settings/experimental", read: () => instanceExperimentalSettingsSchema.parse({ enableAgentChat: true, enableStreamlinedUi: !classic }) },
    { path: `/api/companies/${main.companyId}/chats`, read: () => chats },
    { path: /\/chats\/[^/]+\/\d+\/close$/, method: "POST", read: ({ url }) => {
      const slot = Number(url.pathname.split("/").at(-2));
      const chat = chats.find(item => item.conversationSlot === slot);
      if (!chat) return Response.json({ error: "Chat not found" }, { status: 404 });
      if (chat.conversationCloseDisabledReason) return Response.json({ error: chat.conversationCloseDisabledReason }, { status: 409 });
      chats = chats.filter(item => item.id !== chat.id);
      return { ...chat, status: "done", conversationAgentId: null, conversationUserId: null, conversationState: null };
    } },
  ]);
}
function Review() {
  const classic = useContext(ClassicContext);
  const { setBreadcrumbs } = useBreadcrumbs();
  const { agents, chats } = useAgentChatNavigation();
  const { pathname } = useLocation();
  const currentSlot = Number(pathname.match(/\/chats\/[^/]+\/(\d+)/)?.[1] ?? 1);
  const agent = agents.data?.find(item => item.id === main.id) ?? main;
  useEffect(() => setBreadcrumbs([{ label: agent.name,
    control: <AgentChatHeader agent={agent} showSettings={classic} currentSlot={currentSlot} currentIssue={chats.data?.find(chat => chat.conversationSlot === currentSlot)} />,
    controlKey: `main-tabs:${currentSlot}:${agent.runtimeConfig.heartbeat && JSON.stringify(agent.runtimeConfig.heartbeat)}`,
  }]), [agent, currentSlot, chats.data, classic, setBreadcrumbs]);
  return <CoordinatorPresentation.Provider value={!classic}><div className="min-h-dvh min-w-0 bg-background text-foreground"><BreadcrumbBar />
    <main className="mx-auto flex max-w-3xl flex-col gap-4 p-6"><h2 className="text-lg font-medium">Chat {currentSlot}</h2>
      <p className="text-sm text-muted-foreground">Main Chat 分頁元件驗證</p>
      <p className="text-sm text-muted-foreground">Chat 2 執行中 · Chat 3 有未讀訊息 · + 開啟草稿 · 關閉保留 task 紀錄</p>
    </main>
  </div></CoordinatorPresentation.Provider>;
}
const meta = {
  id: "agent-chat-main-tabs",
  title: "Tasks and conversations/Agent conversations and project handoff/Main Chat tabs",
  component: Review,
  decorators: [(Story, context) => <ClassicContext.Provider value={context.parameters.classic === true}><Story /></ClassicContext.Provider>],
  parameters: { layout: "fullscreen", initialEntries: ["/PAP/chats/paperclip/2"], paperclip: {
    capabilities: ["agent-chat/discovery", "agent-chat/history"], status: "current", implementation: "production", boundary: "fixtures",
    notes: "Production BreadcrumbBar, AgentChatHeader and AgentChatTabs. Isolated list/close fixtures demonstrate selected, running, unread, draft, close confirmation, cap reduction and narrow overflow. Does not exercise full AgentChat/IssueDetail, database migrations, auth, real provider execution or persistence; these require server and app checks.",
  } },
  beforeEach: ({ parameters }) => prepare(parameters.classic === true, Number(parameters.chatLimit ?? 4)).cleanup,
} satisfies Meta<typeof Review>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Coordinator: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const nav = await canvas.findByRole("navigation", { name: "Chat 分頁" });
    await expect(within(nav).getByRole("link", { name: /Chat 2/ })).toHaveAttribute("aria-current", "page");
    await expect(within(nav).getByRole("button", { name: "關閉 Chat 2" })).toBeDisabled();
    await expect(within(nav).queryByRole("button", { name: "關閉 Chat 1" })).not.toBeInTheDocument();
  },
};
export const Classic: Story = { ...Coordinator, parameters: { classic: true } };
export const LoweredCap: Story = { ...Coordinator, parameters: { chatLimit: 1 } };
export const Phone: Story = { ...Coordinator, globals: { viewport: { value: "mobile1" } } };
export const Draft: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole("button", { name: "新增 Chat" }));
    await expect(canvas.findByRole("heading", { name: "Chat 4" })).resolves.toBeVisible();
    await expect(canvas.queryByRole("button", { name: "新增 Chat" })).not.toBeInTheDocument();
  },
};
