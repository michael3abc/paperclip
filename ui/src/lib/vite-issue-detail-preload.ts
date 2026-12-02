import type { Plugin } from "vite";
import { EARLY_CHAT_BOOTSTRAP_GLOBAL, TASK_COLLECTION_PAINTED_EVENT } from "./issue-detail-preload-events";

export function preloadIssueDetail(): Plugin {
  return {
    name: "paperclip-preload-issue-detail",
    apply: "build",
    transformIndexHtml(_html, { bundle }) {
      const issueDetail = Object.values(bundle ?? {}).find((chunk) =>
        chunk.type === "chunk" && chunk.moduleIds.some((id) => id.endsWith("/src/pages/IssueDetail.tsx")),
      );
      if (!issueDetail) return [];
      const chunks = new Map(Object.values(bundle ?? {}).filter(chunk => chunk.type === "chunk").map(chunk => [chunk.fileName, chunk]));
      const dependencies = new Set<string>();
      const visit = (fileName: string) => {
        if (!chunks.has(fileName) || dependencies.has(fileName)) return;
        dependencies.add(fileName);
        for (const imported of chunks.get(fileName)?.imports ?? []) visit(imported);
      };
      visit(issueDetail.fileName);
      const agentChat = [...chunks.values()].find(chunk => chunk.moduleIds.some(id => id.endsWith("/src/pages/AgentChat.tsx")));
      if (agentChat) visit(agentChat.fileName);
      return [{
        tag: "script",
        injectTo: "head-prepend",
        children: `(() => {
          const isDetail = pathname => {
            const parts = pathname.split("/").filter(Boolean);
            const chat = parts[0] === "chats" ? parts.slice(1) : parts[1] === "chats" ? parts.slice(2) : null;
            if (chat) return chat.length === 1 || (chat.length === 2 && /^[1-9][0-9]*$/.test(chat[1]));
            const route = parts.length === 3 ? parts[1] : parts.length === 2 ? parts[0] : null;
            return (route === "issues" && !["all", "active", "backlog", "done", "recent"].includes(parts[parts.length - 1]));
          };
          const append = href => {
            const link = document.createElement("link");
            link.rel = "modulepreload";
            link.href = href;
            link.crossOrigin = "";
            document.head.appendChild(link);
          };
          let requested = false;
          const preload = (speculative = false) => {
            if (requested) return;
            requested = true;
            if (speculative) {
              for (const href of ${JSON.stringify([...dependencies].map(fileName => `/${fileName}`))}) void fetch(href, { credentials: "same-origin", cache: "force-cache", priority: "low" }).then(async response => {
                await response.arrayBuffer();
                if (response.ok && response.headers.get("cache-control")?.split(",").some(value => value.trim().toLowerCase() === "immutable")) append(href);
              }).catch(() => {});
              return;
            }
            for (const href of ${JSON.stringify([...dependencies].map(fileName => `/${fileName}`))}) append(href);
          };
          if (isDetail(location.pathname)) {
            preload();
            // A hard load of a task starts the chat's first-frame data now, in
            // parallel with the app's JavaScript; the page adopts this answer.
            const parts = location.pathname.split("/").filter(Boolean);
            const ref = parts[parts.length - 1];
            if (parts[parts.length - 2] === "issues" && ref) {
              window[${JSON.stringify(EARLY_CHAT_BOOTSTRAP_GLOBAL)}] = {
                ref: decodeURIComponent(ref),
                startedAt: Date.now(),
                promise: fetch("/api/issues/" + ref + "/chat-bootstrap", { credentials: "include", headers: { Accept: "application/json" } })
                  .then(response => response.ok ? response.json() : null)
                  .catch(() => null),
              };
            }
          }
          window.addEventListener(${JSON.stringify(TASK_COLLECTION_PAINTED_EVENT)}, () => preload(true), { once: true });
          const onIntent = event => {
            const link = event.target.closest?.("a[href]");
            if (link?.origin === location.origin && isDetail(link.pathname)) preload(true);
          };
          document.addEventListener("pointerover", onIntent, { passive: true });
          document.addEventListener("pointerdown", onIntent, { passive: true });
          document.addEventListener("focusin", onIntent);
        })();`,
      }];
    },
  };
}
