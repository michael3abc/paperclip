import { expect, it, vi } from "vitest";
import { callChatCommands, chatCommandBody, commandScope, pendingCardProgress } from "./chat-commands.js";

const chat = { companyId:"co", id:"a", conversationAgentId:"agent", assigneeAgentId:"agent", conversationUserId:"owner",
  conversationSessionGeneration:5, status:"in_progress" };
const agent = {companyId:"co",id:"agent",adapterType:"ccpocket_bridge",status:"running"};
const config = {model:"host/codex/family:test",hostId:"host",role:"main"};
it("binds only the personal Chat and its selected host and generation",()=>{
  expect(commandScope(chat,"owner",agent,config,true)).toMatchObject({generation:5,hostId:"host",issueId:"a",provider:"codex"});
  for(const [actor,other,overrides] of [
    ["other",{},{}],["owner",{companyId:"another"},{}],["owner",{id:"new"},{}],["owner",{status:"paused"},{}],
    ["owner",{adapterType:"other"},{}],["owner",{},{hostId:"other"}],["owner",{},{provider:"claude"}],["owner",{},{role:"worker"}],
  ] as const) expect(()=>commandScope(chat,actor,{...agent,...other},{...config,...overrides},true)).toThrow();
});
it("cannot inject a target or a generic command",()=>{
  const common={requestId:"bb5c64eb-0d41-4b61-ae49-ce3737fc694b",revision:"0".repeat(64)};
  for (const patch of [{action:"set",objective:" "},{action:"exec"},{action:"resume",hostId:"X"},{action:"pause",nativeId:"X"},{action:"set",objective:"A".repeat(4001)}])
    expect(chatCommandBody.safeParse({...common,...patch}).success).toBe(false);
  expect(chatCommandBody.parse({...common,action:"set",objective:" A "})).toMatchObject({objective:"A"});
});
it("reports a failed write only once without revealing adapter internals",async()=>{
  const chatCommands=vi.fn().mockRejectedValue(Error("internal diagnostic"));
  await expect(callChatCommands({chatCommands},{action:"pause"})).rejects.toThrow("Command not confirmed");
  expect(chatCommands).toHaveBeenCalledTimes(1);
  await expect(callChatCommands(null,{})).rejects.toThrow("unavailable");
});
it("shows original progress only while waiting, even when heartbeats interleave",()=>{
  const now=new Date();
  const event=(key:string)=>({kind:"ccpocket.card."+key,at:now,text:key});
  const events=[event("heartbeat"),event("tool_use"),event("assistant"),event("waiting")];
  expect(pendingCardProgress(events)).toEqual({at:now,text:"assistant",textAt:now});
  expect(pendingCardProgress([event("delivered"),...events])).toBeNull();
});
