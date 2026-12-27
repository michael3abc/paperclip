// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, afterEach, expect, it } from "vitest";

const css = readFileSync(resolve(import.meta.dirname, "index.css"), "utf8");
// Load the flat Orbit surface rules only. jsdom cannot parse Tailwind directives.
const rules = document.createElement("style");
const groupsStart = css.indexOf(".dark [data-orbit-tasks] :is(.bg-card, .orbit-tasks)");
rules.textContent = css.slice(
  css.indexOf(".dark .paperclip-app-shell[data-orbit]"),
  css.indexOf(".paperclip-app-shell[data-orbit]::before"),
) + css.slice(groupsStart, css.indexOf("@media (pointer: coarse)", groupsStart));
document.head.append(rules);
afterAll(() => rules.remove());

afterEach(() => {
  document.documentElement.classList.remove("dark");
  document.body.replaceChildren();
});

it("applies glass to agent tiles and portalled menus only in the dark Orbit workspace", () => {
  document.body.innerHTML = `
    <main class="paperclip-app-shell" data-orbit>
      <a class="bg-(--agent-detail-tile)"><span class="bg-(--agent-detail-tile-chip)"></span></a>
      <section class="bg-(--agent-detail-tile)"></section>
      <ul class="border bg-(--agent-detail-tile)"><li></li></ul>
    </main>
    <div data-slot="dropdown-menu-content"></div>
    <div data-slot="dropdown-menu-sub-content"></div>
    <aside data-slot="dialog-content"></aside>`;
  const shell = document.querySelector("main")!;
  const surfaces = document.querySelectorAll("a, section, ul, div");
  const glass = (el: Element) => getComputedStyle(el).getPropertyValue("backdrop-filter");
  for (const el of surfaces) expect(glass(el)).toBe("none");
  document.documentElement.classList.add("dark");
  for (const el of surfaces) expect(glass(el)).toContain("blur(");
  for (const el of document.querySelectorAll("li, span, aside")) expect(glass(el)).toBe("none");
  expect(getComputedStyle(shell).getPropertyValue("--agent-detail-tile")).not.toEqual(
    getComputedStyle(shell).getPropertyValue("--agent-detail-tile-hover"),
  );
  shell.removeAttribute("data-orbit");
  for (const el of surfaces) expect(glass(el)).toBe("none");
});

it("frosts only document and attachment rows in the dark workspace and its mobile sheet", () => {
  document.body.innerHTML = `
    <main class="paperclip-app-shell" data-orbit>
      <a data-artifact-row><span>todo.md</span></a>
    </main>
    <aside class="mobile-task-side-panel" data-orbit-sheet>
      <a data-artifact-row><img alt="thumbnail" /></a>
    </aside>
    <section data-artifact-row></section>`;
  const glass = (el: Element) => getComputedStyle(el).getPropertyValue("backdrop-filter");
  for (const row of document.querySelectorAll("[data-artifact-row]")) expect(glass(row)).toBe("none");
  document.documentElement.classList.add("dark");
  for (const row of document.querySelectorAll("a")) {
    expect(glass(row)).toContain("blur(");
    expect(getComputedStyle(row).getPropertyValue("--artifact-row-hover")).toContain("--orbit-accent");
  }
  for (const el of document.querySelectorAll("img, span, section")) expect(glass(el)).toBe("none");
});

it("uses the same Orbit glass for progress, participation and TODO in the dock and mobile portal", () => {
  const tasks = `<div data-orbit-tasks>
    <section class="bg-card"><span role="progressbar"></span></section>
    <section class="orbit-tasks"></section>
    <ul class="bg-card"><li>Review</li></ul>
  </div>`;
  document.body.innerHTML = `
    <main class="paperclip-app-shell" data-orbit>${tasks}</main>
    <aside class="mobile-task-side-panel" data-orbit-sheet>${tasks}</aside>
    <aside class="mobile-task-side-panel"><section class="bg-card"></section></aside>`;
  const groups = document.querySelectorAll("[data-orbit-tasks] > *");
  const glass = (el: Element) => getComputedStyle(el).getPropertyValue("backdrop-filter");
  for (const group of groups) expect(glass(group)).toBe("none");
  document.documentElement.classList.add("dark");
  const dock = getComputedStyle(document.querySelector("main")!);
  const mobile = getComputedStyle(document.querySelector("[data-orbit-sheet]")!);
  for (const token of ["--orbit-glass", "--orbit-blur", "--card", "--muted", "--foreground"]) {
    expect(mobile.getPropertyValue(token)).not.toBe("");
    expect(mobile.getPropertyValue(token)).toBe(dock.getPropertyValue(token));
  }
  for (const group of groups) expect(glass(group)).toContain("var(--orbit-blur)");
  for (const child of document.querySelectorAll("li, span, aside:not([data-orbit-sheet]) section")) {
    expect(glass(child)).toBe("none");
  }
});
