import React, { useState } from "react";

const slots = ["gpt", "gemini", "claude"] as const;
const names = { gpt: "開發 A", gemini: "開發 B", claude: "獨立驗收" };
const workerNames: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  gemini: "Gemini · Compass",
};
const labels: Record<string, string> = {
  auto: "訂閱優先，Compass 備援",
  subscription: "僅訂閱",
  compass: "僅 Compass",
  default: "預設",
  standard: "標準",
  fast: "Fast",
};
type Slot = (typeof slots)[number];
type Pick = { worker: string; model: string; route: string; effort: string; speed: string };
type Entry = {
  worker: string;
  workerLabel?: string;
  preview?: string;
  model: string;
  label: string;
  efforts: string[];
  speeds: string[];
  routes: string[];
};
export type Selection = { menu: Entry[]; workers: Record<Slot, Pick>; version: string; custom: boolean };

export function Workers({
  value,
  project,
  disabled,
  busy,
  save,
}: {
  value: Selection;
  project: boolean;
  disabled: boolean;
  busy: boolean;
  save: (action: string, workers: Selection["workers"]) => void;
}) {
  const [rows, setRows] = useState(value.workers);
  const menu = value.menu;
  const match = (p: Pick) => menu.find((m) => m.worker === p.worker && m.model === p.model);
  const dirty = JSON.stringify(rows) !== JSON.stringify(value.workers);
  const valid = slots.every((s) => !!match(rows[s]));
  function change(slot: Slot, key: keyof Pick, v: string) {
    const now = rows[slot],
      next = { ...now, [key]: v };
    const update = { ...rows };
    if (key === "worker") {
      const other = slots.find((s) => rows[s].worker === v);
      if (other) {
        update[other] = now;
        update[slot] = rows[other];
        setRows(update);
        return;
      }
      next.model = menu.find((m) => m.worker === v)!.model;
    }
    const entry = match(next);
    if (!entry) return;
    if (!entry.routes.includes(next.route) || (key === "model" && match(now)?.routes.length === 1))
      next.route = entry.routes[0];
    if (!entry.efforts.includes(next.effort))
      next.effort = entry.efforts.includes("high") ? "high" : entry.efforts[0];
    if (!entry.speeds.includes(next.speed) || next.route === "compass") next.speed = "standard";
    setRows({ ...update, [slot]: next });
  }
  return (
    <section style={{ display: "grid", gap: 14 }}>
      <div>
        <strong>{project ? "專案 Worker 預設" : "這版規格的 Worker"}</strong>
        <div style={{ marginTop: 4 }}>
          {project ? "只套用至之後啟動的工作。" : value.custom ? "已為這版規格個別指定。" : "沿用專案設定。"}{" "}
          選到另一個角色的 Worker 時，兩者會交換。
        </div>
      </div>
      {slots.map((slot) => {
        const row = rows[slot],
          entry = match(row);
        function select(
          key: keyof Pick,
          label: string,
          options: string[],
          name: (id: string) => string = (id) => labels[id] || id,
        ) {
          return (
            <label style={{ display: "grid", gap: 4, minWidth: 0, fontSize: 12 }}>
              {label}
              <select
                aria-label={names[slot] + " " + label}
                value={row[key]}
                disabled={disabled || busy || options.length < 2}
                style={{
                  width: "100%",
                  minWidth: 0,
                  padding: "6px 7px",
                  borderRadius: 6,
                  border: "1px solid var(--border)",
                  background: "var(--background)",
                  color: "var(--foreground)",
                  fontSize: 13,
                }}
                onChange={(e) => change(slot, key, e.target.value)}
              >
                {!options.includes(row[key]) && (
                  <option disabled value={row[key]}>
                    已不可用
                  </option>
                )}
                {options.map((id) => (
                  <option key={id} value={id}>
                    {name(id)}
                  </option>
                ))}
              </select>
            </label>
          );
        }
        return (
          <fieldset
            key={slot}
            style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 12, minWidth: 0 }}
          >
            <legend style={{ padding: "0 5px", fontWeight: 600 }}>{names[slot]}</legend>
            <div
              style={{
                display: "grid",
                gap: 10,
                gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,155px),1fr))",
              }}
            >
              {select(
                "worker",
                "Worker",
                [...new Set(menu.map((m) => m.worker))],
                (id) => menu.find((m) => m.worker === id)?.workerLabel || workerNames[id] || id,
              )}
              {select(
                "model",
                "模型",
                menu.filter((m) => m.worker === row.worker).map((m) => m.model),
                (id) => menu.find((m) => m.model === id)!.label,
              )}
              {select("route", "使用方式", entry?.routes ?? [])}
              {select("effort", "思考強度", entry?.efforts ?? [])}
              {select("speed", "速度", row.route === "compass" ? ["standard"] : (entry?.speeds ?? []))}
            </div>
            {row.route === "auto" && entry?.preview && (
              <div style={{ marginTop: 8, fontSize: 12 }}>
                {{
                  subscription_first: "預計使用訂閱",
                  subscription_probe: "預計重新檢查訂閱額度",
                  subscription_quota: "訂閱額度耗盡，預計使用 Compass",
                  wait: "目前沒有可用額度",
                }[entry.preview] ?? "啟動時確認額度"}
              </div>
            )}
          </fieldset>
        );
      })}
      <div>以啟動時的額度為準。Fast 僅適用於訂閱。獨立驗收只讀取候選版本。</div>
      {!valid && <div role="alert">已儲存的選項目前無法使用，請改選或還原。</div>}
      {disabled ? (
        <div>先建立規格文件，即可為這版另選 Worker。</div>
      ) : (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <button
            style={{
              border: "1px solid currentColor",
              padding: "6px 12px",
              borderRadius: 6,
              opacity: busy || !dirty || !valid ? 0.55 : 1,
            }}
            disabled={busy || !dirty || !valid}
            onClick={() => save("save", rows)}
          >
            {project ? "儲存專案設定" : "只儲存這版設定"}
          </button>
          {value.custom && (
            <button disabled={busy} onClick={() => save("reset", rows)}>
              {project ? "還原初始設定" : "恢復沿用專案"}
            </button>
          )}
          <span role="status">{busy ? "儲存中…" : dirty ? "尚未儲存" : value.custom ? "已儲存" : ""}</span>
        </div>
      )}
      <div>由專案 main 啟動，只產生本機補丁，不會推送或合併。</div>
    </section>
  );
}
