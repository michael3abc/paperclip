// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MarkdownBody } from "./MarkdownBody";

vi.mock("../context/ThemeContext", () => ({ useTheme: () => ({ theme: "light" }) }));

it("keeps parsed history across wrapper changes and updates content and image resolution", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const resolve = vi.fn((src: string) => src);
  const render = (className: string, body: string, resolver = resolve) =>
    act(async () => {
      root.render(<MarkdownBody className={className} resolveImageSrc={resolver}>{body}</MarkdownBody>);
    });
  try {
    const history = "![example](/one.jpg)\n\n" + "- **已完成**\n".repeat(100);
    await render("first", history);
    expect(host.querySelectorAll("li")).toHaveLength(100);
    resolve.mockClear();
    await render("second", history);
    expect(host.querySelector(".second")).toBeTruthy();
    expect(resolve).not.toHaveBeenCalled();
    await render("second", "![updated](/two.jpg)");
    expect(host.querySelector("img")?.getAttribute("src")).toBe("/two.jpg");
    await render("second", "![updated](/two.jpg)", vi.fn((src: string) => "/new" + src));
    expect(host.querySelector("img")?.getAttribute("src")).toBe("/new/two.jpg");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
