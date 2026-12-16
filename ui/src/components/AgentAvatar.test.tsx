// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { AgentAvatar } from "./AgentAvatar";

it("keeps the responsive candidate through ref replay and releases it on unmount", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(<StrictMode><AgentAvatar name="Test" /></StrictMode>));
  const image = host.querySelector("img")!;
  expect(image.srcset).toMatch(/ 2x$/);
  expect(image.getAttribute("loading")).toBe("lazy");
  act(() => root.unmount());
  expect(image.hasAttribute("srcset")).toBe(false);
});
