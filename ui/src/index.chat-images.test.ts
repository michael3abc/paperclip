import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(import.meta.dirname, "index.css"), "utf8");
const thread = readFileSync(resolve(import.meta.dirname, "components/IssueChatThread.tsx"), "utf8");
const bubble = readFileSync(resolve(import.meta.dirname, "components/task-chat/TaskChatBubble.tsx"), "utf8");

function ruleBody(selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  return match ? match[1] : null;
}

describe("chat message images", () => {
  it("caps inline images to a preview size while keeping their aspect ratio", () => {
    const body = ruleBody(".paperclip-chat-markdown img");
    expect(body).not.toBeNull();
    expect(body).toMatch(/max-height:\s*var\(--chat-markdown-image-max-height\)/);
    expect(body).toMatch(/max-width:\s*var\(--chat-markdown-image-max-width\)/);
    expect(body).toMatch(/width:\s*auto/);
    expect(body).toMatch(/height:\s*auto/);
    expect(css).toMatch(/--chat-markdown-image-max-height:\s*[^;]+;/);
    expect(css).toMatch(/--chat-markdown-image-max-width:\s*[^;]+;/);
  });

  it("marks chat and comment bodies with the preview-size class", () => {
    expect(thread).toContain("\"paperclip-chat-markdown text-sm leading-6\"");
    expect(bubble).toContain("cn(\"paperclip-chat-markdown\", isOwnMessage && \"paperclip-markdown-on-accent\")");
  });
});
