import { z } from "zod";

/** Server-owned presentation only. Never authorizes execution or replay. */
export const unexecutedToolCallTextSchema = z.object({
  tools: z.array(z.string().regex(/^[\w.:-]+$/)).min(1),
  formats: z.array(z.enum(["qwen_xml", "hermes_json"])).min(1),
  callCount: z.number().int().positive(),
  start: z.number().int().nonnegative(),
}).strict();
export type UnexecutedToolCallText = z.infer<typeof unexecutedToolCallTextSchema>;

// Preserve UTF-16 offsets while excluding fenced and inline Markdown code.
// Unmatched inline backticks are literal text, as in CommonMark.
function outsideMarkdownCode(body: string): string {
  const chars = body.split("");
  let fence: { char: string; length: number } | null = null;
  let offset = 0;
  for (const line of body.split(/(?<=\n)/)) {
    // Container prefixes also cover fenced examples in lists and blockquotes.
    const fenceLine = line.replace(/^(?:[ \t]*>[ \t]?)*[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?/, "");
    const marker = /^(`{3,}|~{3,})(.*?)(?:\r?\n)?$/.exec(fenceLine);
    const wasFenced = fence !== null;
    if (marker) {
      if (!fence && (marker[1][0] !== "`" || !marker[2].includes("`"))) {
        fence = { char: marker[1][0], length: marker[1].length };
      } else if (fence && marker[1][0] === fence.char && marker[1].length >= fence.length && !marker[2].trim()) {
        fence = null;
      }
    }
    if (wasFenced || fence) chars.fill(" ", offset, offset + line.length);
    offset += line.length;
  }
  const unfenced = chars.join("");
  const ticks = [...unfenced.matchAll(/`+/g)];
  const nextByLength = new Map<number, number>();
  const closingIndexes: Array<number | undefined> = [];
  for (let i = ticks.length - 1; i >= 0; i--) {
    closingIndexes[i] = nextByLength.get(ticks[i][0].length);
    nextByLength.set(ticks[i][0].length, i);
  }
  for (let i = 0; i < ticks.length; i++) {
    const match = ticks[i];
    let escapes = 0;
    for (let i = match.index - 1; i >= 0 && body[i] === "\\"; i--) escapes++;
    if (escapes % 2) continue;
    const closingIndex = closingIndexes[i];
    if (closingIndex === undefined) continue;
    const end = ticks[closingIndex];
    chars.fill(" ", match.index, end.index + end[0].length);
    i = closingIndex;
  }
  return chars.join("");
}

/** Detect only the contiguous trailing group of textual calls outside code. */
export function detectUnexecutedToolCallText(body: string): UnexecutedToolCallText | null {
  const outside = outsideMarkdownCode(body);
  const blocks: Array<{ start: number; end: number; tool: string; format: UnexecutedToolCallText["formats"][number] }> = [];
  const openings = /<tool_call>/g;
  let opening: RegExpExecArray | null;
  while ((opening = openings.exec(outside))) {
    const start = opening.index;
    const contentStart = start + opening[0].length;
    const close = body.indexOf("</tool_call>", contentStart);
    const contentEnd = close < 0 ? body.length : close;
    const content = body.slice(contentStart, contentEnd);
    const fn = /^\s*<function=([\w.:-]+)>/.exec(content);
    if (fn) {
      // A missing closing tag is the observed truncated Qwen XML form.
      blocks.push({ start, end: close < 0 ? body.length : close + 12, tool: fn[1], format: "qwen_xml" });
    } else if (close >= 0) {
      try {
        const value = JSON.parse(content);
        if (value && typeof value.name === "string" && /^[\w.:-]+$/.test(value.name) && Object.hasOwn(value, "arguments")) {
          blocks.push({ start, end: close + 12, tool: value.name, format: "hermes_json" });
        }
      } catch { /* Not a Hermes tool-call object. */ }
    }
    // Ignore tool-like text inside a recognized call's arguments.
    if (blocks.at(-1)?.start === start) openings.lastIndex = blocks.at(-1)!.end;
  }
  let cursor = body.length;
  const trailing: typeof blocks = [];
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.end > cursor || body.slice(block.end, cursor).trim()) break;
    trailing.unshift(block);
    cursor = block.start;
  }
  if (!trailing.length) return null;
  return {
    start: cursor,
    tools: [...new Set(trailing.map(block => block.tool))],
    formats: [...new Set(trailing.map(block => block.format))],
    callCount: trailing.length,
  };
}
