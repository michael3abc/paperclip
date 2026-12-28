import type { PaperclipPluginManifestV1 } from "@paperclipai/plugin-sdk";

const manifest: PaperclipPluginManifestV1 = {
  id: "paperclip.pstack",
  apiVersion: 1,
  version: "0.1.0",
  displayName: "pstack Automation",
  author: "Paperclip",
  description: "Parallel development, independent review and revision-bound GitLab delivery",
  categories: ["automation", "ui"],
  capabilities: ["projects.read", "issues.read", "issue.documents.read", "ui.detailTab.register"],
  entrypoints: { worker: "./dist/worker.js", ui: "./dist/ui" },
  ui: {
    slots: [
      {
        type: "detailTab",
        id: "project",
        displayName: "pstack",
        exportName: "ProjectTab",
        entityTypes: ["project"],
      },
      {
        type: "taskDetailView",
        id: "delivery",
        displayName: "pstack",
        exportName: "IssuePanel",
        entityTypes: ["issue"],
      },
    ],
  },
};
export default manifest;
