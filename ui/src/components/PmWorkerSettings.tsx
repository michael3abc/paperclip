import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatPmWorkerPolicyJson, pmWorkerHarnessLabel, pmWorkerPolicySchema, type PmWorkerHarness, type PmWorkerPolicy, type PmWorkerPolicyView, type PmWorkerSelection } from "@paperclipai/shared";
import { agentsApi } from "../api/agents";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/select";
import { Input } from "./ui/input";

type Row = PmWorkerSelection & { agentId: string; harness: PmWorkerHarness };
type MainProvider = "claude" | "codex" | "antigravity";

/**
 * What a main agent's native subagents use with this default (CC Pocket adapter subagent_settings_v1; Owner 2026-11-16
 * 「C. 指定 subagent 用的模型，s.t. 會自動匯入我 worker 那邊設定的」). A default of the main's own harness becomes the subagent
 * model (mapped to the main's subscription/Compass route when needed); any other default leaves the main model.
 */
export function subagentModelHint(mainProvider: MainProvider, row: Pick<Row, "harness" | "model" | "thinking"> | undefined, catalogProvider?: string): string | null {
  if (!row?.model) return null;
  const parts = row.model.split("/");
  const engine = row.harness === "claude_local" ? "claude" : row.harness === "codex_local" ? "codex" : row.harness === "agy_local" ? "antigravity"
    : parts.length >= 3 ? parts[1] : catalogProvider;
  const model = row.harness === "ccpocket_bridge" && parts.length >= 3 ? parts.slice(2).join("/") : row.model;
  const name = mainProvider === "claude" ? "Claude" : mainProvider === "codex" ? "Codex" : "Antigravity";
  if (engine !== mainProvider || mainProvider === "antigravity")
    return `Native subagents use the main agent's own model: ${pmWorkerHarnessLabel(row.harness, row.model)} ${model} cannot run as a ${name} subagent. Create a worker task to use it.`;
  return `Native subagents use ${model}${row.thinking ? ` (${row.thinking})` : ""}${mainProvider === "codex"
    ? " for fresh spawns; full-history forks keep the main model and sub-agents keep the main's speed" : ", including Explore and Plan"}. It follows the main's subscription or Compass route and applies from the next turn.`;
}
const modelKey = (id: string, binding?: PmWorkerSelection["aiConnection"]) => binding
  ? `${id}::${binding.mode}:${binding.connectionId}:${binding.grantId}` : id;

type WorkerProblem = { row?: number; field: string; message: string };
const fieldLabels: Record<string, string> = {
  harness: "Harness", model: "Model", thinking: "Thinking", permission: "Permission", speed: "Speed",
  purpose: "Purpose", id: "Selection ID", defaultSelectionId: "Default", maxConcurrentWorkers: "最多同時 worker 數", workers: "Workers",
};

function workerPolicyProblems(rows: Row[], catalog: PmWorkerPolicyView["catalog"], draft: PmWorkerPolicy): WorkerProblem[] {
  const problems: WorkerProblem[] = [];
  const add = (field: string, message: string, row?: number) => {
    const existing = problems.find(problem => problem.row === row && problem.field === field);
    if (existing) existing.message += ` ${message}`;
    else problems.push({ row, field, message });
  };
  if (!rows.length) add("workers", "No rows; add a worker option.");
  if (!rows.some(row => row.id === draft.defaultSelectionId)) add("defaultSelectionId", "Choose a default worker option.");
  const rowIndexes = new Map<string, number[]>();
  rows.forEach((row, index) => {
    const indexes = rowIndexes.get(row.agentId) ?? [];
    indexes.push(index); rowIndexes.set(row.agentId, indexes);
    const worker = catalog.find(item => item.agentId === row.agentId);
    const model = worker?.models.find(item => modelKey(item.id, item.aiConnection) === modelKey(row.model, row.aiConnection ?? worker.defaultAiConnection));
    if (!worker) add("harness", "Worker unavailable; choose an available worker.", index);
    if (!row.model) add("model", "Choose a model.", index);
    else if (worker && !model) add("model", `${row.model} is no longer offered; choose another model.`, index);
    if (model && row.thinking !== null && !model.thinking.includes(row.thinking)) add("thinking", `${row.thinking} is not supported by the chosen model.`, index);
    if (!row.permission) add("permission", "not chosen; choose a permission.", index);
    else if (worker && !worker.permissions.includes(row.permission)) add("permission", `${row.permission} is not supported by the chosen worker.`, index);
    if (model && !model.speeds.includes(row.speed)) add("speed", `${row.speed} is not supported by the chosen model.`, index);
  });
  const parsed = pmWorkerPolicySchema.safeParse(draft);
  if (!parsed.success) for (const issue of parsed.error.issues) {
    const [root, workerIndex, group, selectionIndex, field] = issue.path;
    if (root === "workers" && typeof workerIndex === "number") {
      const worker = draft.workers[workerIndex]!;
      const indexes = rowIndexes.get(worker.agentId)!;
      if (group === "selections" && typeof selectionIndex === "number") {
        add(field === "aiConnection" ? "model" : String(field ?? "id"), issue.message, indexes[selectionIndex]);
      } else {
        for (const index of indexes) add(group === "agentId" ? "harness" : String(group ?? "harness"), issue.message, index);
      }
    } else add(String(root ?? "policy"), issue.message);
  }
  return problems;
}

export function PmWorkerSettings({ agentId, mainProvider }: { agentId: string; mainProvider?: MainProvider }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["pm-worker-policy", agentId], queryFn: () => agentsApi.workerPolicy(agentId), retry: false, refetchOnWindowFocus: false });
  if (query.error && !query.data) return <p role="alert">{query.error.message} <Button variant="outline" onClick={() => void query.refetch()}>Reload</Button></p>;
  if (!query.data) return <p>Loading worker settings…</p>;
  return <WorkerEditor key={agentId} agentId={agentId} mainProvider={mainProvider} initial={query.data} onSaved={async () => {
    await client.invalidateQueries({ queryKey: ["pm-worker-policy", agentId] });
    await client.invalidateQueries({ queryKey: ["agents"] });
  }} />;
}

function WorkerEditor({ agentId, mainProvider, initial, onSaved }: { agentId: string; mainProvider?: MainProvider; initial: PmWorkerPolicyView; onSaved: () => Promise<void> }) {
  const problemsId = useId();
  const [base, setBase] = useState(initial);
  const [rows, setRows] = useState<Row[]>(() => initial.policy?.workers.flatMap(worker => worker.selections.map(choice => ({ ...choice, agentId: worker.agentId, harness: worker.harness }))) ?? []);
  const [defaultId, setDefaultId] = useState(initial.policy?.defaultSelectionId ?? "");
  const [maxConcurrentWorkers, setMaxConcurrentWorkers] = useState(String(initial.policy?.maxConcurrentWorkers ?? ""));
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false);
  const change = (id: string, patch: Partial<Row>) => { setRows(values => values.map(row => row.id === id ? { ...row, ...patch } : row)); setSaved(false); };
  const workers: PmWorkerPolicy["workers"] = [];
  for (const { agentId: workerId, harness, ...choice } of rows) {
    let worker = workers.find(worker => worker.agentId === workerId);
    if (!worker) { worker = { agentId: workerId, harness, selections: [] }; workers.push(worker); }
    worker.selections.push(choice);
  }
  const draft: PmWorkerPolicy = { version: 2, defaultSelectionId: defaultId, workers, ...(maxConcurrentWorkers === "" ? {} : { maxConcurrentWorkers: Number(maxConcurrentWorkers) }) };
  async function save() {
    setBusy(true); setError(""); setSaved(false);
    try {
      const policy = pmWorkerPolicySchema.parse(draft);
      const receipt = await agentsApi.saveWorkerPolicy(agentId, { policy, baseRevision: base.revision, baseHash: base.documentHash });
      const current = await agentsApi.workerPolicy(agentId);
      if (current.revision !== receipt.revision || current.documentHash !== receipt.documentHash) throw new Error("Worker settings changed after saving. Reload to review the current version.");
      setBase(current); setRows(current.policy?.workers.flatMap(worker => worker.selections.map(choice => ({ ...choice, agentId: worker.agentId, harness: worker.harness }))) ?? []);
      setDefaultId(current.policy?.defaultSelectionId ?? ""); setMaxConcurrentWorkers(String(current.policy?.maxConcurrentWorkers ?? "")); setSaved(true); await onSaved();
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  const problems = workerPolicyProblems(rows, base.catalog, draft);
  const invalid = (field: string, row?: number) => problems.some(problem => problem.field === field && problem.row === row);
  const fieldProps = (field: string, row?: number) => ({
    "aria-invalid": invalid(field, row) || undefined,
    "aria-describedby": invalid(field, row) ? problemsId : undefined,
    className: "aria-invalid:border-destructive aria-invalid:ring-destructive/20",
  });
  return <section className="space-y-4" aria-label="Worker 選用">
    <h2 className="text-lg font-medium">Worker 選用</h2>
    <fieldset disabled={busy} className="space-y-4">
      <label className="grid gap-2">最多同時 worker 數
        <Input {...fieldProps("maxConcurrentWorkers")} aria-label="最多同時 worker 數" type="number" min={1} max={100} step={1} placeholder="不限"
          value={maxConcurrentWorkers} onChange={event => { setMaxConcurrentWorkers(event.target.value); setSaved(false); }} />
        <span className="text-sm text-muted-foreground">留空表示不限；達上限的 worker 任務會排隊。</span>
      </label>
      {rows.map((row, index) => {
        const catalog = base.catalog.find(worker => worker.agentId === row.agentId);
        const model = catalog?.models.find(model => modelKey(model.id, model.aiConnection) === modelKey(row.model, row.aiConnection ?? catalog.defaultAiConnection));
        const invalidId = invalid("id", index) || rows.some((other, otherIndex) => otherIndex !== index && other.id === row.id);
        return <div key={invalidId ? `${row.id}-${index}` : row.id} aria-invalid={invalidId || undefined} aria-describedby={invalidId ? problemsId : undefined} className="space-y-3 rounded-md border border-border p-4 aria-invalid:border-destructive">
          <div className="flex items-center justify-between gap-3">
            <label className="flex items-center gap-2"><input type="radio" aria-invalid={invalid("defaultSelectionId") || undefined} aria-describedby={invalid("defaultSelectionId") ? problemsId : undefined} className="aria-invalid:ring-2 aria-invalid:ring-destructive/20" name={`default-worker-${agentId}`} checked={defaultId === row.id} onChange={() => { setDefaultId(row.id); setSaved(false); }} />Default</label>
            <Button variant="ghost" onClick={() => { setRows(values => values.filter(value => value.id !== row.id)); if (defaultId === row.id) setDefaultId(""); setSaved(false); }}>Remove</Button>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-6">
            <label>Harness<NativeSelect {...fieldProps("harness", index)} aria-label={`Worker ${index + 1} harness`} value={row.agentId} onChange={event => {
              const worker = base.catalog.find(worker => worker.agentId === event.target.value)!;
              change(row.id, { agentId: worker.agentId, harness: worker.harness, aiConnection: undefined, model: "", thinking: null, permission: "" as Row["permission"], speed: "standard" });
            }}><option value="" disabled>Choose harness</option>{base.catalog.map(worker => <option key={worker.agentId} value={worker.agentId}>{pmWorkerHarnessLabel(worker.harness, worker.provider)} · {worker.name}</option>)}
              {row.agentId && !catalog && <option value={row.agentId}>Unavailable worker</option>}</NativeSelect></label>
            <label>Model<NativeSelect {...fieldProps("model", index)} aria-label={`Worker ${index + 1} model`} value={modelKey(row.model, row.aiConnection ?? catalog?.defaultAiConnection)} onChange={event => {
              const selected = catalog?.models.find(item => modelKey(item.id, item.aiConnection) === event.target.value);
              if (selected) change(row.id, { model: selected.id, aiConnection: selected.aiConnection, thinking: null, speed: "standard" });
            }}>
              <option value="" disabled>Choose model</option>{catalog?.models.map(model => <option key={modelKey(model.id, model.aiConnection)} value={modelKey(model.id, model.aiConnection)}>{model.label}</option>)}
              {row.model && !model && <option value={modelKey(row.model, row.aiConnection ?? catalog?.defaultAiConnection)}>{row.model} · Unavailable</option>}</NativeSelect></label>
            <label>Thinking<NativeSelect {...fieldProps("thinking", index)} aria-label={`Worker ${index + 1} thinking`} value={row.thinking ?? ""} disabled={!model?.thinking.length} onChange={event => change(row.id, { thinking: event.target.value || null })}>
              <option value="">Auto</option>{model?.thinking.map(value => <option key={value}>{value}</option>)}
              {row.thinking && !model?.thinking.includes(row.thinking) && <option value={row.thinking}>{row.thinking} · Unavailable</option>}</NativeSelect></label>
            <label>Permission<NativeSelect {...fieldProps("permission", index)} aria-label={`Worker ${index + 1} permission`} value={row.permission} onChange={event => change(row.id, { permission: event.target.value as Row["permission"] })}>
              <option value="" disabled>Choose permission</option>{catalog?.permissions.map(value => <option key={value}>{value}</option>)}
              {row.permission && !catalog?.permissions.includes(row.permission) && <option value={row.permission}>{row.permission} · Unavailable</option>}</NativeSelect></label>
            <label>Speed<NativeSelect {...fieldProps("speed", index)} aria-label={`Worker ${index + 1} speed`} value={row.speed} disabled={!model} onChange={event => change(row.id, { speed: event.target.value as Row["speed"] })}>
              <option value="standard">Standard</option><option value="fast" disabled={!model?.speeds.includes("fast")}>Fast</option></NativeSelect></label>
            <label>Purpose<Input {...fieldProps("purpose", index)} aria-label={`Worker ${index + 1} purpose`} value={row.purpose ?? ""} maxLength={500} placeholder="用途" onChange={event => change(row.id, { purpose: event.target.value })} /></label>
          </div>
        </div>;
      })}
      {mainProvider && (() => {
        const row = rows.find(row => row.id === defaultId);
        const hint = subagentModelHint(mainProvider, row, base.catalog.find(worker => worker.agentId === row?.agentId)?.provider);
        return hint ? <p role="note" aria-label="Native subagent model" className="text-sm text-muted-foreground">{hint}</p> : null;
      })()}
      <Button variant="outline" disabled={rows.length >= 100} onClick={() => { setRows(values => [...values, { id: crypto.randomUUID(), agentId: "", harness: "claude_local", model: "", thinking: null, permission: "" as Row["permission"], speed: "standard", purpose: "" }]); setSaved(false); }}>Add worker option</Button>
    </fieldset>
    <details><summary>Worker settings JSON</summary><pre aria-label="Worker settings JSON" className="whitespace-pre-wrap break-words text-sm">{formatPmWorkerPolicyJson(draft)}</pre></details>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {saved && <p role="status">Worker settings and {base.documentPath} saved.</p>}
    <div className="flex items-end justify-between gap-3">
      <Button variant="outline" disabled={busy} onClick={async () => {
        try { const current = await agentsApi.workerPolicy(agentId); setBase(current); setRows(current.policy?.workers.flatMap(worker => worker.selections.map(choice => ({ ...choice, agentId: worker.agentId, harness: worker.harness }))) ?? []); setDefaultId(current.policy?.defaultSelectionId ?? ""); setMaxConcurrentWorkers(String(current.policy?.maxConcurrentWorkers ?? "")); setError(""); setSaved(false); }
        catch (error) { setError(String(error)); }
      }}>Discard and reload</Button>
      <div className="flex flex-col items-end gap-2">
        {problems.length > 0 && <ul id={problemsId} aria-label="Worker save problems" className="space-y-1 text-sm text-destructive">
          {problems.map((problem, index) => {
            const row = problem.row === undefined ? undefined : rows[problem.row];
            const label = row ? `Worker ${problem.row! + 1}${row.purpose?.trim() || row.model ? ` (${row.purpose?.trim() || row.model})` : ""} · ` : "";
            return <li key={index}>{label}{fieldLabels[problem.field] ?? "Worker policy"}: {problem.message}</li>;
          })}
        </ul>}
        <Button aria-describedby={problems.length ? problemsId : undefined} disabled={busy || problems.length > 0} onClick={() => void save()}>{busy ? "Saving…" : "Save workers"}</Button>
      </div>
    </div>
  </section>;
}
