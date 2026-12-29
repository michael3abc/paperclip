import { Workers, type Selection } from "./Workers.js";
import React, { useState, useEffect, useRef } from "react";
import { usePluginAction, type PluginDetailTabProps } from "@paperclipai/plugin-sdk/ui";

type Config = {
  enabled: boolean;
  autoFix: boolean;
  autoMerge: boolean;
  mode: string;
  maxFix: number;
  maxCI: number;
  maxConcurrent: number;
};
type Job = {
  stage: string;
  number: number;
  strategy: string;
  round: number;
  attempts: number;
  cancelResult?: string;
  sha?: string;
  mr?: number;
  url?: string;
  pipeline?: number;
  merged?: string;
  tp?: { environment: string; commit: string };
  knownCost: number;
  unpriced: number;
  ciSeconds: number | null;
  avoided: number;
  error?: string;
  reviews: { name: string; selected: string; results: { label: string; score: number; pass: boolean }[] }[];
  usage: { role: string; stage: string; model: string; route: string; ms?: number }[];
  history: { stage: string; at: number }[];
  baseline?: {
    count: number;
    firstPass: number | null;
    attempts: number | null;
    waitSeconds: number | null;
    revertRate: number | null;
  };
};
type View = {
  config: Config;
  snapshot?: boolean;
  selection?: Selection;
  policyHash?: string;
  number?: number;
  revision?: string;
  job?: Job;
  repository?: string;
  branch?: string;
  models?: string[];
};

function Panel({ context, project }: { context: PluginDetailTabProps["context"]; project: boolean }) {
  const invoke = usePluginAction("delivery");
  const latest = useRef(invoke);
  latest.current = invoke;
  const [data, set] = useState<View>();
  const [draft, edit] = useState<Config>();
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);
  const id = context.entityId;
  const companyId = context.companyId;
  const args = project ? { companyId, projectId: id } : { companyId, issueId: id };
  const generation = useRef(0);
  async function act(action: string, workers?: Selection["workers"]) {
    const request = ++generation.current;
    if (action !== "read") lock(true);
    try {
      const result =
        action !== "read"
          ? await latest.current({
              workers,
              version: data?.selection?.version,
              ...args,
              action,
              revision: data?.revision,
              policyHash: data?.policyHash,
              number: data?.job?.number,
              config: draft,
            })
          : undefined;
      const view = (
        data?.snapshot && result ? result : await latest.current({ ...args, action: "read" })
      ) as View;
      if (request !== generation.current) return;
      set(view);
      fail("");
      if (project) edit(view.config);
    } catch (e) {
      if (request === generation.current) fail(e instanceof Error ? e.message : "無法取得執行紀錄");
    } finally {
      if (request === generation.current) lock(false);
    }
  }
  useEffect(() => {
    set(undefined);
    edit(undefined);
    lock(false);
    void act("read");
    return () => {
      generation.current++;
    };
  }, [companyId, id]);
  const j = data?.job;
  const active = j && !["delivered", "stopped", "blocked", "manual-merge"].includes(j.stage);
  useEffect(() => {
    if (active && !busy && !error) {
      const timer = setTimeout(() => void act("read"), 10000);
      return () => clearTimeout(timer);
    }
  }, [data, busy, error]);
  const button = (action: string, label: string, disabled = false) => (
    <button
      type="button"
      disabled={disabled || busy}
      onClick={() => void act(action)}
      style={{
        border: "1px solid currentColor",
        padding: "5px 10px",
        borderRadius: 6,
        opacity: disabled || busy ? 0.5 : 1,
      }}
    >
      {label}
    </button>
  );
  return (
    <section style={{ display: "grid", gap: 10, padding: 12, fontSize: 13 }}>
      <strong>pstack · 平行開發與獨立驗收</strong>
      {data?.snapshot && data.selection && (
        <>
          <div>
            {data.repository} → {data.branch}
            {!project && data.number ? " · 規格第 " + data.number + " 版" : ""}
          </div>
          <Workers
            key={data.selection.version}
            value={data.selection}
            project={project}
            busy={busy}
            disabled={!project && !data.revision}
            save={(action, rows) => void act(action, rows)}
          />
        </>
      )}
      {error && (
        <div role="alert">
          {error} {button("read", "重新讀取")}
        </div>
      )}
      {!data && !error && "正在讀取…"}
      {project && !data?.snapshot && draft && (
        <>
          <div>
            {data?.repository} → {data?.branch}
          </div>
          <div>{data?.models?.join(" · ")}</div>
          {(["enabled", "autoFix", "autoMerge"] as const).map((key, i) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={draft[key]}
                onChange={(e) => edit({ ...draft, [key]: e.target.checked })}
              />
              {["啟用專案", "自動修正", "自動合併"][i]}
            </label>
          ))}
          <label>
            開發模式　
            <select value={draft.mode} onChange={(e) => edit({ ...draft, mode: e.target.value })}>
              {["adaptive", "swarm", "arena", "hybrid"].map((m, i) => (
                <option key={m} value={m}>
                  {["自適應", "分工", "競作", "先競作再分工"][i]}
                </option>
              ))}
            </select>
          </label>
          <span>同時處理 1 份規格，強制獨立驗收及送驗前檢查</span>
          {(["maxFix", "maxCI"] as const).map((key, i) => (
            <label key={key}>
              {i ? "送驗次數上限" : "修正回合上限"}　
              <input
                type="number"
                min={i}
                max={2 + i}
                value={draft[key]}
                onChange={(e) => edit({ ...draft, [key]: Number(e.target.value) })}
              />
            </label>
          ))}
          {button("save", "儲存專案設定")}
        </>
      )}
      {!project && data && !data.snapshot && (
        <>
          <div>
            {data.revision ? "規格第 " + data.number + " 版" : "請先建立 spec 文件"} ·{" "}
            {data.config.autoMerge ? "通過後自動合併" : "人工合併"}
          </div>
          <div>
            {button("start", "授權並啟動這版", !data.config.enabled || !data.revision || !!active)}{" "}
            {active && button("stop", "停止後續執行")}
          </div>
          {j && (
            <>
              <b>
                第 {j.number} 版 · {j.strategy} · {j.stage}
              </b>
              {j.cancelResult && <div>GitLab 合併佇列 · {j.cancelResult}</div>}
              {j.error && <div role="alert">{j.error}</div>}
              <div>
                修正 {j.round} 次 · 送驗 {j.attempts} 次 · CI{" "}
                {j.ciSeconds === null ? "未知" : j.ciSeconds + " 秒"} · 估計少送 {j.avoided} 次
              </div>
              <div>
                已知費用 US$ {j.knownCost.toFixed(4)} · 待定價 {j.unpriced} 筆
              </div>
              {j.reviews.map((r) => (
                <div key={r.name}>
                  {r.name}　
                  {r.results
                    .map((v) => v.label + " " + v.score + " " + (v.pass ? "通過" : "淘汰"))
                    .join(" ／ ")}{" "}
                  → {r.selected ?? "退回"}
                </div>
              ))}
              {j.mr && (
                <div>
                  <a href={j.url} target="_blank" rel="noreferrer">
                    GitLab !{j.mr}
                  </a>
                  　{j.pipeline && "Pipeline #" + j.pipeline}
                </div>
              )}
              <div>
                合併 {j.merged?.slice(0, 12) ?? "未確認"} · TP {j.tp?.commit.slice(0, 12) ?? "未確認"}
              </div>
              {j.baseline && (
                <div>
                  歷史 {j.baseline.count} 支 MR · 首次通過率{" "}
                  {j.baseline.firstPass === null ? "未知" : (j.baseline.firstPass * 100).toFixed(1) + "%"} ·
                  平均送驗 {j.baseline.attempts ?? "未知"}
                </div>
              )}
              <details>
                <summary>執行模型與歷程</summary>
                {j.usage.map((u, i) => (
                  <div key={i}>
                    {u.stage} · {u.model} · {u.route} · {Math.round((u.ms ?? 0) / 1000)} 秒
                  </div>
                ))}
                {j.history.map((h, i) => (
                  <div key={i}>
                    {new Date(h.at).toLocaleString()} · {h.stage}
                  </div>
                ))}
              </details>
            </>
          )}
        </>
      )}
    </section>
  );
}
export function ProjectTab({ context }: PluginDetailTabProps) {
  return <Panel context={context} project />;
}
export function IssuePanel({ context }: PluginDetailTabProps) {
  return <Panel context={context} project={false} />;
}
