// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi, afterEach } from "vitest";
import { api } from "@/api/client";
import { nativeOptions, useNativeChat, type Snapshot } from "./NativeChatCommands";

const snapshot: Snapshot = {provider:"codex",attached:true,nativePlan:true,compact:true,model:"host/codex/name",
  builtins:["goal","plan","skills","permissions"],revision:"a".repeat(64),goalKnown:true,
  goal:{objective:"Review the clip",status:"active",tokensUsed:55,tokenBudget:300,timeUsedSeconds:110},
  catalog:{skills:["translate"],apps:["sample"],plugins:["system-pet"],commands:["inspect","goal"]}};
afterEach(()=>vi.restoreAllMocks());
it("groups project commands and native references without a duplicate Goal",()=>{
  const items=nativeOptions(snapshot);
  expect(items.filter(x=>x.command==="goal")).toHaveLength(1);
  expect(items.find(x=>x.command==="inspect")).toMatchObject({group:"Project",disabled:true});
  expect(items.find(x=>x.command==="translate")?.insertText).toBe("$translate");
  expect(items.find(x=>x.command==="new")?.group).toBe("Paperclip");
  expect(items.find(x=>x.command==="review")?.disabled).toBe(true);
  const claude=nativeOptions({...snapshot,provider:"claude",goalKnown:false,catalog:{...snapshot.catalog!,commands:["code-review","goal"]}});
  expect(claude.find(x=>x.command==="review")?.disabled).toBe(false);
  expect(claude.find(x=>x.command==="goal")?.disabled).toBe(true);
  expect(nativeOptions({...snapshot,nativePlan:false}).find(x=>x.command==="plan")?.disabled).toBe(true);
});
it("keeps a busy goal, original activity and command response distinct, without retries",async()=>{
  const view=document.createElement("div"); const root=createRoot(view);
  const get=vi.spyOn(api,"get").mockResolvedValue({...snapshot,progress:{at:"2026-12-25T15:20:00Z",text:"BI263 download",textAt:null}});
  const post=vi.spyOn(api,"post").mockRejectedValue(Error("Delivery uncertain"));
  let controls!:ReturnType<typeof useNativeChat>;
  function Host({id,locked=false}:{id:string;locked?:boolean}){
    controls=useNativeChat(id,snapshot.model,id,true,locked);return controls.panel;
  }
  try {
    await act(async()=>root.render(<Host id="first"/>));
    expect(view.textContent).toContain("Waiting for the preceding turn");
    expect(view.textContent).toContain("BI263 download");
    expect(view.textContent).toContain("Review the clip");
    expect(view.textContent).toContain("55 / 300 tokens");
    await act(async()=>controls.open("goal"));
    expect(view.querySelector("input")?.value).toBe("Review the clip");
    await act(async()=>{await controls.apply("pause");});
    expect(view.textContent).toContain("Delivery uncertain");
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/issues/first/chat-commands",expect.objectContaining({action:"pause",revision:snapshot.revision}));
    await act(async()=>root.render(<Host id="first" locked/>));
    await act(async()=>{await controls.apply("clear");});
    expect(post).toHaveBeenCalledTimes(1);
    get.mockResolvedValue({...snapshot,goal:null,attached:false});
    await act(async()=>root.render(<Host id="other"/>));
    expect(view.textContent).not.toContain("Review the clip");
    expect(get).toHaveBeenLastCalledWith("/issues/other/chat-commands?catalog=1");
  } finally {await act(async()=>root.unmount());}
});
