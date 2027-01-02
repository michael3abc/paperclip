import { useMemo, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@/lib/router";
import { costsApi } from "../api/costs";
import { queryKeys } from "../lib/queryKeys";
import { formatCents, formatTokens } from "../lib/utils";
import { ProjectUsageTable } from "./ProjectUsageTable";
import { ExternalApiUsageTable } from "./ExternalApiUsageTable";
import {
  isModelCostPeriod,
  MODEL_COST_PERIODS,
  modelCostPeriodStartIso,
  splitModelCosts,
  splitModelTokens,
  type ModelCostPeriod,
  type ModelCostSplit,
  type ModelCostWhole,
  type ModelTokenWhole,
} from "../lib/model-cost-split";

const SIZE = 120;
const RADIUS = 56;
const CENTER = SIZE / 2;

function percent(share: number): string {
  if (share > 0 && share < 0.01) return "<1%";
  return `${Math.round(share * 100)}%`;
}

function arcPath(start: number, end: number): string {
  const startAngle = start * 2 * Math.PI - Math.PI / 2;
  const endAngle = end * 2 * Math.PI - Math.PI / 2;
  const x1 = CENTER + RADIUS * Math.cos(startAngle);
  const y1 = CENTER + RADIUS * Math.sin(startAngle);
  const x2 = CENTER + RADIUS * Math.cos(endAngle);
  const y2 = CENTER + RADIUS * Math.sin(endAngle);
  const large = end - start > 0.5 ? 1 : 0;
  return `M ${CENTER} ${CENTER} L ${x1} ${y1} A ${RADIUS} ${RADIUS} 0 ${large} 1 ${x2} ${y2} Z`;
}

interface PieSlice {
  key: string;
  label: string;
  share: number;
  color: string;
  models: string[];
  amount: string;
  breakdown?: { key: string; label: string; amount: string }[];
}

function sliceTitle(slice: PieSlice, valueLabel: string): string {
  return `${slice.label}: ${slice.amount} (${percent(slice.share)}) ${valueLabel}\n${slice.models.join(", ")}`;
}

function SharePie({ slices, empty, valueLabel, ariaLabel }: { slices: PieSlice[]; empty: string; valueLabel: string; ariaLabel: string }) {
  if (slices.length === 0) {
    return <p className="text-xs text-muted-foreground">{empty}</p>;
  }
  let cursor = 0;
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        className="h-28 w-28 shrink-0"
        role="img"
        aria-label={ariaLabel}
      >
        {slices.length === 1 ? (
          <circle cx={CENTER} cy={CENTER} r={RADIUS} fill={slices[0]!.color}>
            <title>{sliceTitle(slices[0]!, valueLabel)}</title>
          </circle>
        ) : (
          slices.map((slice) => {
            const start = cursor;
            cursor += slice.share;
            return (
              <path
                key={slice.key}
                d={arcPath(start, cursor)}
                fill={slice.color}
                stroke="var(--card)"
                strokeWidth={2}
                strokeLinejoin="round"
                className="transition-opacity hover:opacity-80"
              >
                <title>{sliceTitle(slice, valueLabel)}</title>
              </path>
            );
          })
        )}
      </svg>
      <ul className="min-w-0 flex-1 space-y-1">
        {slices.map((slice) => {
          const legend = (
            <>
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: slice.color }} />
              <span className="min-w-0 flex-1 truncate">{slice.label}</span>
              <span className="tabular-nums text-muted-foreground">{percent(slice.share)}</span>
              <span className="tabular-nums">{slice.amount}</span>
            </>
          );
          return (
            <li key={slice.key} className="text-xs" title={slice.models.join(", ")}>
              {slice.breakdown ? (
                <details>
                  <summary className="group flex cursor-pointer items-center gap-2">
                    {legend}
                    <ChevronRight aria-hidden="true" className="size-3 shrink-0 group-open:rotate-90" />
                  </summary>
                  <ul className="mt-1 space-y-1 pl-4">
                    {slice.breakdown.map((item) => (
                      <li key={item.key} className="flex items-center justify-between gap-2">
                        <span className="truncate">{item.label}</span>
                        <span className="tabular-nums">{item.amount}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : <div className="flex items-center gap-2">{legend}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function formatTrialCents(cents: number): string {
  return cents > 0 && cents < 0.5 ? "<$0.01" : formatCents(cents);
}

export function ModelCostPie({ whole, valueLabel, ariaLabel, formatAmount = formatCents }: {
  whole: ModelCostWhole; valueLabel: string; ariaLabel: string; formatAmount?: (cents: number) => string;
}) {
  return (
    <SharePie
      slices={whole.slices.map((slice) => ({
        ...slice, amount: formatAmount(slice.cents),
        breakdown: slice.breakdown?.map((item) => ({ ...item, amount: formatAmount(item.value) })),
      }))}
      empty="No priced usage in this period"
      valueLabel={valueLabel}
      ariaLabel={ariaLabel}
    />
  );
}

export function ModelTokenPie({ whole, ariaLabel }: { whole: ModelTokenWhole; ariaLabel: string }) {
  return (
    <SharePie
      slices={whole.slices.map((slice) => ({
        ...slice, amount: formatTokens(slice.tokens),
        breakdown: slice.breakdown?.map((item) => ({ ...item, amount: formatTokens(item.value) })),
      }))}
      empty="No token usage in this period"
      valueLabel="tokens"
      ariaLabel={ariaLabel}
    />
  );
}

export function UnpricedNote({ whole, kind, showingTrial = false }: {
  whole: ModelCostWhole; kind: "subscription" | "compass"; showingTrial?: boolean;
}) {
  if (whole.unpriced.length === 0) return null;
  const parts = whole.unpriced.map((item) =>
    kind === "subscription"
      ? `${item.label} ${formatTokens(item.tokens)} tokens`
      : `${item.label} ${item.events} run${item.events === 1 ? "" : "s"}`,
  );
  return (
    <p className="text-(length:--text-nano) text-muted-foreground">
      {kind === "subscription" ? "Unpriced usage, excluded from estimate: "
        : showingTrial ? "Unpriced runs outside the estimate: " : "Unpriced runs, not in total: "}
      {parts.join(" · ")}
      {kind === "compass" && whole.unpriced.map(({ key, label, reference }) => reference && (
        <span key={key} className="block">
          {label} reference estimate for {reference.events} event{reference.events === 1 ? "" : "s"} ({reference.tokens.toLocaleString("en-US")} tokens)
          {" · "}{reference.cents < 0.5 ? "<$0.01" : formatCents(reference.cents)} USD, excluded from recorded total.
          Standard short-context input, cache reads and output. Cache writes are not priced separately.
        </span>
      ))}
    </p>
  );
}

function recordedCompassTotal(whole: ModelCostWhole): string {
  return whole.slices.length === 0 && whole.unpriced.length > 0 ? "Unpriced" : formatCents(whole.totalCents);
}

function CompassCostSection({ compass, compassTrial }: Pick<ModelCostSplit, "compass" | "compassTrial">) {
  const [preferTrial, setPreferTrial] = useState(true);
  const trial = preferTrial ? compassTrial : null;
  const hasClaude = !!compassTrial?.claudeEvents;
  const hasAstra = !!compassTrial?.astraCents;
  const label = hasClaude && hasAstra ? "estimates" : hasClaude ? "Claude estimate" : "Astra estimate";
  const description = hasClaude && hasAstra ? "Claude and Astra standard-price estimates"
    : hasClaude ? "Claude standard-price estimate" : "Astra standard-price estimate";

  return (
    <section className="min-w-0 space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h4 className="text-xs font-medium">Compass</h4>
        <span className="text-sm font-semibold tabular-nums">
          {trial ? formatTrialCents(trial.whole.totalCents) : recordedCompassTotal(compass)}
        </span>
      </div>
      {compassTrial && (
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Compass cost view">
          <Button variant={trial ? "secondary" : "ghost"} size="xs" aria-pressed={!!trial} onClick={() => setPreferTrial(true)}>
            With {label}
          </Button>
          <Button variant={trial ? "ghost" : "secondary"} size="xs" aria-pressed={!trial} onClick={() => setPreferTrial(false)}>
            Recorded
          </Button>
        </div>
      )}
      <p className="text-(length:--text-nano) text-muted-foreground">
        {trial ? compass.slices.length > 0
          ? <>Recorded Compass total <span className="tabular-nums">{recordedCompassTotal(compass)}</span> plus {description}</>
          : description
          : "Estimated spend at list price"}
      </p>
      <ModelCostPie
        whole={trial?.whole ?? compass}
        valueLabel={trial ? `Compass with ${description}` : "Compass estimate"}
        ariaLabel={trial ? `Compass cost by model with ${description}` : "Compass cost by model"}
        formatAmount={trial ? formatTrialCents : formatCents}
      />
      {trial && hasClaude && (
        <p className="text-(length:--text-nano) text-muted-foreground">
          Standard USD rates for {trial.claudeEvents} Claude 5.6 {trial.claudeEvents === 1 ? "run" : "runs"}.
          Cache writes use ordinary input rates.
        </p>
      )}
      {trial && hasAstra && (
        <div className="text-xs">
          <p className="flex flex-wrap gap-x-2">
            <span>GPT-6.3 Astra standard-price estimate</span>
            <span className="whitespace-nowrap font-medium tabular-nums">{formatTrialCents(trial.astraCents)} ({percent(trial.astraShare)})</span>
          </p>
          <p className="text-(length:--text-nano) text-muted-foreground">
            Standard short-context rates in USD. Cache writes use ordinary input rates.
            {trial.legacyEvents > 0 && (
              <> Standard rates assumed for {trial.legacyEvents} unpriced {trial.legacyEvents === 1 ? "run" : "runs"}. Actual tiers are unknown.</>
            )}
            {trial.subsetEvents > 0 && <> {trial.subsetEvents} eligible unpriced {trial.subsetEvents === 1 ? "run" : "runs"} included.</>}
            {trial.uncoveredEvents > 0 && <> {trial.uncoveredEvents} unpriced Astra {trial.uncoveredEvents === 1 ? "run" : "runs"} outside estimate.</>}
            {" "}Other unpriced usage stays outside the total.
          </p>
        </div>
      )}
      <UnpricedNote whole={trial?.whole ?? compass} kind="compass" showingTrial={!!trial} />
    </section>
  );
}

const PERIOD_STORAGE_KEY = "paperclip.dashboard.modelCostPeriod";

function readStoredPeriod(): ModelCostPeriod {
  try {
    const stored = window.localStorage.getItem(PERIOD_STORAGE_KEY);
    return isModelCostPeriod(stored) ? stored : "month";
  } catch {
    return "month";
  }
}

export type ModelUsageMeasure = "cost" | "tokens";

const MEASURE_STORAGE_KEY = "paperclip.dashboard.modelUsageMeasure";
const MEASURES: ReadonlyArray<{ key: ModelUsageMeasure; label: string }> = [
  { key: "cost", label: "Cost" },
  { key: "tokens", label: "Tokens" },
];

function readStoredMeasure(): ModelUsageMeasure {
  try {
    return window.localStorage.getItem(MEASURE_STORAGE_KEY) === "tokens" ? "tokens" : "cost";
  } catch {
    return "cost";
  }
}

export function MeasurePicker({ value, onChange }: { value: ModelUsageMeasure; onChange: (measure: ModelUsageMeasure) => void }) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Show cost or tokens">
      {MEASURES.map((measure) => (
        <Button
          key={measure.key}
          variant={value === measure.key ? "secondary" : "ghost"}
          size="xs"
          onClick={() => onChange(measure.key)}
          aria-pressed={value === measure.key}
        >
          {measure.label}
        </Button>
      ))}
    </div>
  );
}

export function PeriodPicker({ value, onChange }: { value: ModelCostPeriod; onChange: (period: ModelCostPeriod) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Cost period">
      {MODEL_COST_PERIODS.map((period) => (
        <Button
          key={period.key}
          variant={value === period.key ? "secondary" : "ghost"}
          size="xs"
          onClick={() => onChange(period.key)}
          aria-pressed={value === period.key}
        >
          {period.label}
        </Button>
      ))}
    </div>
  );
}

export function ModelCostPies({ companyId }: { companyId: string }) {
  const [period, setPeriodState] = useState<ModelCostPeriod>(readStoredPeriod);
  const setPeriod = (next: ModelCostPeriod) => {
    setPeriodState(next);
    try {
      window.localStorage.setItem(PERIOD_STORAGE_KEY, next);
    } catch {
      // Remembering the choice is a convenience only.
    }
  };
  const [measure, setMeasureState] = useState<ModelUsageMeasure>(readStoredMeasure);
  const setMeasure = (next: ModelUsageMeasure) => {
    setMeasureState(next);
    try {
      window.localStorage.setItem(MEASURE_STORAGE_KEY, next);
    } catch {
      // Remembering the choice is a convenience only.
    }
  };
  const from = modelCostPeriodStartIso(period);
  const detail = MODEL_COST_PERIODS.find((entry) => entry.key === period)!.detail;
  const { data, error } = useQuery({
    queryKey: queryKeys.usageByProvider(companyId, from, undefined),
    queryFn: () => costsApi.byProvider(companyId, from),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  const split = useMemo(() => splitModelCosts(data ?? []), [data]);
  const tokens = useMemo(() => splitModelTokens(data ?? []), [data]);

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2 md:col-span-2">
      <span className="text-(length:--text-nano) text-muted-foreground">{detail}</span>
      <div className="flex flex-wrap items-center gap-3">
        <MeasurePicker value={measure} onChange={setMeasure} />
        <PeriodPicker value={period} onChange={setPeriod} />
      </div>
    </div>
  );

  return (
    <div className="grid gap-6 md:grid-cols-2">
      {header}
      {error ? <p role="status" className="text-xs text-destructive md:col-span-2">Could not load model costs</p>
        : !data ? <p className="text-xs text-muted-foreground md:col-span-2">Loading…</p>
        : measure === "tokens" ? <>
      <section className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h4 className="text-xs font-medium">Compass</h4>
          <span className="text-sm font-semibold tabular-nums">{formatTokens(tokens.compass.totalTokens)} tokens</span>
        </div>
        <p className="text-(length:--text-nano) text-muted-foreground">Recorded input, cache-read and output tokens</p>
        <ModelTokenPie whole={tokens.compass} ariaLabel="Compass tokens by model" />
      </section>
      <section className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h4 className="text-xs font-medium">Subscription</h4>
          <span className="text-sm font-semibold tabular-nums">{formatTokens(tokens.subscription.totalTokens)} tokens</span>
        </div>
        <p className="text-(length:--text-nano) text-muted-foreground">
          Recorded input, cache-read and output tokens, including models without a price
        </p>
        <ModelTokenPie whole={tokens.subscription} ariaLabel="Subscription tokens by model" />
      </section>
      </> : <>
      <CompassCostSection key={JSON.stringify([companyId, period, from])} compass={split.compass} compassTrial={split.compassTrial} />
      <section className="space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <h4 className="text-xs font-medium">Subscription</h4>
          <span className="text-sm font-semibold tabular-nums">
            {split.subscription.slices.length === 0 && split.subscription.unpriced.length > 0
              ? "Unpriced"
              : formatCents(split.subscription.totalCents)}
          </span>
        </div>
        <p className="text-(length:--text-nano) text-muted-foreground">
          API list-price estimate (USD), not subscription fees or charges
        </p>
        <p className="text-(length:--text-nano) text-muted-foreground">
          Recorded input, cache-read and output tokens; assumes standard processing. Cache writes are not fully itemized.
        </p>
        <ModelCostPie
          whole={split.subscription}
          valueLabel="API list-price estimate (USD)"
          ariaLabel="Subscription API list-price estimate by model in USD"
        />
        <UnpricedNote whole={split.subscription} kind="subscription" />
      </section>
      </>}
      <ProjectUsageTable companyId={companyId} from={from} />
      <ExternalApiUsageTable companyId={companyId} from={from} />
      <Link to="/costs" className="text-(length:--text-nano) text-muted-foreground underline underline-offset-2 md:col-span-2">
        Costs details
      </Link>
    </div>
  );
}
