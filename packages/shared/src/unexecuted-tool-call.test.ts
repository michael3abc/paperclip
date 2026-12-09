import { describe, expect, it } from "vitest";
import { detectUnexecutedToolCallText } from "./unexecuted-tool-call.js";

const xml = (name = "exec") => `<tool_call>\n<function=${name}>\n<parameter=cmd>\nstatus --recent\n</parameter>\n</function>\n</tool_call>`;
const json = '<tool_call>{"name":"read_file","arguments":{"path":"README.md"}}</tool_call>';

describe("final-response unexecuted tool text", () => {
  it.each([
    ["HOM-1125 first sanitized case", `我先確認最近幾則留言與草稿…\n${xml()}`, ["exec"], ["qwen_xml"], 1],
    ["HOM-1125 second sanitized case", "<tool_call><function=exec><parameter=command>status --recent", ["exec"], ["qwen_xml"], 1],
    ["Hermes JSON", json, ["read_file"], ["hermes_json"], 1],
    ["missing function close", "<tool_call><function=exec>status</tool_call>", ["exec"], ["qwen_xml"], 1],
    ["adjacent mixed calls", `${xml()}\n${json}\n${xml()}  `, ["exec", "read_file"], ["qwen_xml", "hermes_json"], 3],
  ] as const)("detects %s", (_label, body, tools, formats, callCount) => {
    expect(detectUnexecutedToolCallText(body)).toMatchObject({ tools, formats, callCount });
    expect(body.slice(detectUnexecutedToolCallText(body)!.start)).toMatch(/^<tool_call>/);
  });

  it.each([
    ["normal reply", "完成。"],
    ["middle block", `${xml()}\n這是語法示例。`],
    ["backtick fence", `\`\`\`xml\n${xml()}\n\`\`\``],
    ["tilde fence", `~~~\n${xml()}\n~~~`],
    ["unclosed fence", `\`\`\`\n${xml()}`],
    ["unclosed quoted fence", `> \`\`\`xml\n> ${json}`],
    ["unclosed list fence", `- ~~~xml\n  ${json}`],
    ["inline example", `範例：\`${xml()}\``],
    ["multi-backtick inline", `\`\`${json}\`\``],
    ["no function", "<tool_call>just text"],
    ["invalid JSON", '<tool_call>{"name":"read_file"}</tool_call>'],
  ])("ignores %s", (_label, body) => expect(detectUnexecutedToolCallText(body)).toBeNull());

  it("only includes the trailing adjacent group", () => {
    const body = `${xml("earlier")}\n說明。\n${json}`;
    expect(detectUnexecutedToolCallText(body)?.tools).toEqual(["read_file"]);
  });
  it("detects a real call after a closed fenced example", () => {
    expect(detectUnexecutedToolCallText(`\`\`\`xml\n${xml("example")}\n\`\`\`\n${json}`)?.tools).toEqual(["read_file"]);
  });
});
