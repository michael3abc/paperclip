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
  expect(nativeOptions({...snapshot,nativePlan:false}).find(x=>x.command==="plan")).toMatchObject({
    disabled: true, disabledReason: "Plan mode unavailable on this host",
  });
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
    const click = async (selector: string) => {
      const button = view.querySelector<HTMLButtonElement>(selector);
      expect(button).not.toBeNull();
      await act(async () => button!.click());
    };
    const summary = 'section[aria-label="Session goal"] button[aria-expanded]';
    const queue = 'section[aria-label="Pending delivery"]';
    expect(view.querySelector(summary)?.getAttribute("aria-expanded")).toBe("false");
    expect(view.querySelector(queue)).toBeNull();
    expect(controls.progress).toMatchObject({ kind: "queued", text: "BI263 download" });
    expect(view.textContent).not.toContain("BI263 download");
    expect(view.textContent?.match(/Review the clip/g)).toHaveLength(1);
    expect(view.textContent).toContain("55 / 300 tokens · 1m 50s");
    expect(view.querySelector("textarea")).toBeNull();
    await act(async()=>controls.open("status"));
    expect(view.textContent).toContain("Waiting for the preceding turn");
    expect(view.textContent).not.toContain("BI263 download");
    expect(controls.progress).toMatchObject({ kind: "queued", text: "BI263 download" });
    await act(async()=>controls.open("goal"));
    expect(view.querySelector(queue)).toBeNull();
    expect(view.querySelector(summary)?.getAttribute("aria-expanded")).toBe("true");
    expect(view.textContent?.match(/Review the clip/g)).toHaveLength(1);
    expect(view.querySelector("textarea")).toBeNull();
    await click('button[aria-label="Edit goal"]');
    expect(view.querySelector("textarea")?.value).toBe("Review the clip");
    expect(view.querySelector("p")?.textContent).not.toBe("Review the clip");
    await act(async () => {
      view.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(view.querySelector("textarea")).toBeNull();
    expect(view.querySelector('[aria-label="More goal actions"]')).toBeTruthy();
    await click(summary);
    expect(view.querySelector(summary)?.getAttribute("aria-expanded")).toBe("false");
    expect(post).not.toHaveBeenCalled();
    await act(async()=>{await controls.apply("pause");});
    expect(view.textContent).toContain("Delivery uncertain");
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/issues/first/chat-commands",expect.objectContaining({action:"pause",revision:snapshot.revision}));
    await act(async()=>root.render(<Host id="first" locked/>));
    expect(view.querySelector<HTMLButtonElement>('button[aria-label="Pause goal"]')?.disabled).toBe(true);
    await act(async()=>{await controls.apply("clear");});
    expect(post).toHaveBeenCalledTimes(1);
    await act(async()=>root.render(<Host id="first"/>));
    await act(async()=>controls.open("goal", true));
    expect(view.querySelector("textarea")?.value).toBe("Review the clip");
    get.mockResolvedValue({...snapshot,goal:null,attached:false});
    await act(async()=>root.render(<Host id="other"/>));
    expect(view.querySelector("textarea")).toBeNull();
    expect(view.textContent).not.toContain("Review the clip");
    expect(get).toHaveBeenLastCalledWith("/issues/other/chat-commands?catalog=1");
  } finally {await act(async()=>root.unmount());}
});

it("saves a multiline goal once from the editor and restores the compact summary", async () => {
  const view = document.createElement("div");
  const root = createRoot(view);
  const objective = "Review one clip\nThen verify timestamps";
  const next = { ...snapshot, goal: { ...snapshot.goal!, objective, tokensUsed: 3_937_433, tokenBudget: null, timeUsedSeconds: 18_039 } };
  const get = vi.spyOn(api, "get").mockResolvedValue(snapshot);
  const post = vi.spyOn(api, "post").mockImplementation(async () => {
    get.mockResolvedValue(next);
    return next;
  });
  function Host() {
    return useNativeChat("chat", snapshot.model, "owner", true, false).panel;
  }
  try {
    await act(async () => root.render(<Host />));
    const summary = () => view.querySelector<HTMLButtonElement>('button[aria-expanded]:not([aria-haspopup])')!;
    await act(async () => summary().click());
    await act(async () => view.querySelector<HTMLButtonElement>('[aria-label="Edit goal"]')!.click());
    const field = view.querySelector("textarea")!;
    const key = (ctrlKey: boolean) => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey, bubbles: true }));
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, objective);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      key(false);
    });
    expect(post).not.toHaveBeenCalled();
    await act(async () => { key(true); });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/issues/chat/chat-commands", expect.objectContaining({ action: "set", objective }));
    expect(summary().getAttribute("aria-expanded")).toBe("false");
    expect(view.querySelector("textarea")).toBeNull();
    expect(view.textContent).toContain("3.9M tokens · 5h");
    await act(async () => summary().click());
    expect(view.textContent).toContain((3_937_433).toLocaleString() + " tokens");
    expect(view.textContent?.split(objective)).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
  }
});


it("keeps waiting without a note distinct and drops old progress on delivery or a turn change", async () => {
  const view = document.createElement("div");
  const root = createRoot(view);
  const progress = { at: "2026-12-25T15:20:00Z", text: "   ", textAt: null };
  const get = vi.spyOn(api, "get").mockResolvedValue({ ...snapshot, goal: null, progress });
  let controls!: ReturnType<typeof useNativeChat>;
  function Host({ run }: { run: string }) {
    controls = useNativeChat("chat", snapshot.model, "owner", true, false, run);
    return controls.panel;
  }
  try {
    await act(async () => root.render(<Host run="old" />));
    expect(view.textContent).toBe("");
    expect(controls.progress).toMatchObject({ kind: "queued", runId: "old", text: null });
    get.mockResolvedValue({ ...snapshot, goal: null, progress: { ...progress, text: "Checking files" } });
    await act(async () => { await controls.refresh(); });
    expect(controls.progress).toMatchObject({ kind: "queued", text: "Checking files" });
    expect(view.textContent).toBe("");
    get.mockReturnValueOnce(new Promise(() => {}));
    await act(async () => root.render(<Host run="new" />));
    expect(controls.progress).toBeNull();
    await act(async () => { await controls.refresh(); });
    expect(controls.progress).toMatchObject({ kind: "queued", text: "Checking files" });
    get.mockResolvedValue({ ...snapshot, goal: null, progress: null });
    await act(async () => { await controls.refresh(); });
    expect(controls.progress).toBeNull();
    expect(view.textContent).toBe("");
  } finally { await act(async () => root.unmount()); }
});

it("shows native Goal reports between runs and drops stale or superseded reads", async () => {
  const view = document.createElement("div");
  const root = createRoot(view);
  const note = { text: "開始第二批", at: "2026-12-27T08:12:00.000Z" };
  const next = { ...snapshot, goalReports: [note], progress: null };
  const get = vi.spyOn(api, "get").mockResolvedValue(next);
  const post = vi.spyOn(api, "post").mockResolvedValue({ ...snapshot, goal: null });
  let chat!: ReturnType<typeof useNativeChat>;
  function Host({ scope = "first", run }: { scope?: string; run?: string }) {
    chat = useNativeChat("chat", snapshot.model, scope, !!run, false, run);
    return chat.panel;
  }
  try {
    await act(async () => root.render(<Host />));
    expect(chat.progress).toEqual({ kind: "goal", reports: [note] });
    expect(view.textContent).not.toContain(note.text);
    await act(async () => root.render(<Host run="new" />));
    expect(chat.progress).toBeNull();
    get.mockResolvedValue({ ...next, progress: { text: "Queued reply" } });
    await act(async () => { await chat.refresh(); });
    expect(chat.progress).toMatchObject({ kind: "queued", text: "Queued reply" });
    get.mockResolvedValue(next);
    await act(async () => root.render(<Host />));
    let late!: (value: unknown) => void;
    get.mockReturnValueOnce(new Promise(resolve => { late = resolve; }));
    await act(async () => { void chat.refresh(); });
    get.mockResolvedValue({ ...snapshot, goal: null });
    await act(async () => root.render(<Host scope="next" />));
    await act(async () => { late(next); });
    expect(chat.progress).toBeNull();
    get.mockResolvedValue({ ...next, goalReports: [], goalReportsUnavailable: true });
    await act(async () => { await chat.refresh(); });
    expect(view.textContent).toContain("Goal updates unavailable");
    get.mockResolvedValue({ ...next, goal: { ...snapshot.goal, status: "complete" } });
    await act(async () => { await chat.refresh(); });
    expect(chat.progress).toEqual({ kind: "goal", reports: [note] });
    expect(post).not.toHaveBeenCalled();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    get.mockResolvedValue({ ...snapshot, goal: null });
    await act(async () => { await chat.apply("clear"); });
    expect(chat.progress).toBeNull();
  } finally { await act(async () => root.unmount()); }
});
