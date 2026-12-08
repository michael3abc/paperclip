// @vitest-environment jsdom
import { act, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Company } from "@paperclipai/shared";
import { SidebarCompanyMenu } from "./SidebarCompanyMenu";
import { SidebarCompanyMenu as ProductionSidebarCompanyMenu } from "./SidebarCompanyMenu.production";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fixture = vi.hoisted(() => ({
  pathname: "/HOM/issues",
  navigate: vi.fn(),
  setSelectedCompanyId: vi.fn(),
  companies: [] as Company[],
}));

vi.mock("@/lib/router", () => ({
  useLocation: () => ({ pathname: fixture.pathname, search: "", hash: "" }),
  useNavigate: () => fixture.navigate,
  Link: ({ to, children, disableIssueQuicklook: _quicklook, ...props }: {
    to: string;
    children: ReactNode;
    disableIssueQuicklook?: boolean;
  }) => <a href={to} {...props}>{children}</a>,
}));
vi.mock("./PluginOrganizationSwitcher", () => ({
  PluginOrganizationSwitcher: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@/context/CompanyContext", () => ({
  useCompany: () => ({
    companies: fixture.companies,
    selectedCompany: fixture.companies[0],
    setSelectedCompanyId: fixture.setSelectedCompanyId,
    companyListUnavailable: false,
    retryCompanies: vi.fn(),
  }),
}));
vi.mock("@/context/DialogContext", () => ({ useDialogActions: () => ({ openOnboarding: vi.fn() }) }));
vi.mock("../context/SidebarContext", () => ({ useSidebar: () => ({ isMobile: false, setSidebarOpen: vi.fn() }) }));
vi.mock("@/hooks/useCloudInstance", () => ({ useCloudInstance: () => null }));
vi.mock("@/hooks/useHiddenSettings", () => ({ useHiddenSettings: () => ({ hidden: new Set(), loaded: true }) }));
vi.mock("@/hooks/useCompanyOrder", () => ({
  useCompanyOrder: ({ companies }: { companies: Company[] }) => ({ orderedCompanies: companies, persistOrder: vi.fn() }),
}));
vi.mock("@/hooks/useSignOut", () => ({ useSignOut: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("@/hooks/useCompanyHomePath", () => ({ useCompanyHomePath: () => ({ path: "/dashboard" }) }));
vi.mock("@/api/auth", () => ({ authApi: { getSession: async () => null } }));

function company(id: string, name: string, issuePrefix: string) {
  return { id, name, issuePrefix, status: "active", logoUrl: null } as unknown as Company;
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  fixture.pathname = "/HOM/issues";
  fixture.navigate.mockReset();
  fixture.setSelectedCompanyId.mockReset();
  fixture.companies = [company("home", "Home", "HOM"), company("shopee", "Shopee", "SHO")];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = "";
});

async function renderOpenMenu(Menu: ComponentType<{ open?: boolean; onOpenChange?: (open: boolean) => void }>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Menu open onOpenChange={() => undefined} />
      </QueryClientProvider>,
    );
  });
}

function companyLink(name: string) {
  const link = Array.from(document.body.querySelectorAll<HTMLAnchorElement>("a[role='menuitem']"))
    .find((anchor) => anchor.textContent?.includes(name));
  if (!link) throw new Error(`No company link for ${name}`);
  return link;
}

describe.each([
  ["SidebarCompanyMenu", SidebarCompanyMenu],
  ["SidebarCompanyMenu.production", ProductionSidebarCompanyMenu],
])("%s company rows", (_label, Menu) => {
  it("renders each company as a link to its home page so the browser offers open-in-new-tab", async () => {
    await renderOpenMenu(Menu);

    expect(companyLink("Shopee").getAttribute("href")).toBe("/SHO/dashboard");
    expect(companyLink("Home").getAttribute("href")).toBe("/HOM/dashboard");
  });

  it("switches company in place on a plain click without a full page load", async () => {
    await renderOpenMenu(Menu);
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });

    await act(async () => { companyLink("Shopee").dispatchEvent(event); });

    expect(event.defaultPrevented).toBe(true);
    expect(fixture.setSelectedCompanyId).toHaveBeenCalledWith("shopee");
    expect(fixture.navigate).toHaveBeenCalledWith("/SHO/dashboard");
  });

  it("leaves modified clicks to the browser and keeps this tab on its company", async () => {
    await renderOpenMenu(Menu);
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true });

    await act(async () => { companyLink("Shopee").dispatchEvent(event); });

    expect(event.defaultPrevented).toBe(false);
    expect(fixture.setSelectedCompanyId).not.toHaveBeenCalled();
    expect(fixture.navigate).not.toHaveBeenCalled();
  });
});
