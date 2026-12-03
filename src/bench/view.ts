import { names, systems as order, tiers, type BenchRecord, type Summary, type System } from "./schema";
import { summarize } from "./summarize";

type Outcome = Pick<BenchRecord, "correct" | "error" | "costUsd" | "pathTaken" | "answer">;
type QueryRow = Pick<BenchRecord, "id" | "tier" | "query" | "gold" | "split"> & { outcomes: Partial<Record<System, Outcome>> };

export function buildView(summary: Summary, records: BenchRecord[]) {
  const { meta } = summary;
  const grouped = summarize(records, meta);
  const systems = order.flatMap(id => grouped.systems.filter(s => s.system === id)
    .map(s => ({ system: id, name: names[id], ...s.overall })));
  const byTier = tiers.flatMap(tier => systems.map(({ system }) => {
    const { accuracy, n } = grouped.systems.find(s => s.system === system)!.perTier[tier];
    return { tier, system, accuracy, n };
  }));
  const queries = new Map<string, QueryRow>();
  for (const r of records) {
    const row: QueryRow = queries.get(r.id) ?? { id: r.id, query: r.query, tier: r.tier, gold: r.gold, split: r.split, outcomes: {} };
    if (row.outcomes[r.system] || !meta.systems.includes(r.system) || r.runId !== meta.runId) throw new Error("Invalid record pairs");
    row.outcomes[r.system] = { answer: r.answer.slice(0, 400), correct: r.correct && r.error === null, error: r.error, costUsd: r.costUsd, pathTaken: r.pathTaken };
    queries.set(r.id, row);
  }
  const rows = [...queries.values()];
  const complete = rows.filter(r => Object.keys(r.outcomes).length === systems.length);
  const hits = (row: QueryRow) => Object.values(row.outcomes).filter(o => o.correct).length;
  const adaptive = systems.find(s => s.system === "neuroroute");
  const comparisons = grouped.comparisons.map(c => {
    const baseline = systems.find(s => s.system === c.baseline)!;
    const costDeltaPct = c.costSavingsPct === null ? null : -c.costSavingsPct;
    const interval = adaptive?.wilson95, base = baseline.wilson95;
    const overlap = interval && base && interval[0] <= base[1] && base[0] <= interval[1];
    let cost = "Relative cost is undefined because the baseline cost was zero.";
    if (costDeltaPct === 0) cost = "NeuroRoute and " + baseline.name + " cost the same.";
    else if (costDeltaPct !== null) cost = "NeuroRoute cost " + Math.abs(costDeltaPct).toFixed(1) + "% " + (costDeltaPct > 0 ? "more" : "less") + " than " + baseline.name + ".";
    const accuracy = "Accuracy difference: " + c.accuracyDeltaPoints.toFixed(1) + " percentage points.";
    const uncertainty = overlap ? " The accuracy difference may be chance because the Wilson intervals overlap."
      : " The observed accuracy intervals are separate.";
    return { ...c, costDeltaPct, interpretation: cost + " " + accuracy + uncertainty };
  });
  const highlight = systems.filter(s => s.n && s.costPerCorrectUsd !== null).sort((a,b) => a.costPerCorrectUsd! - b.costPerCorrectUsd!)[0] ?? null;
  return {
    header: { headline: summary.headline, caveats: summary.caveats, meta, flags: { smallSample: systems.some(s => s.n < 30),
      differentIdSets: complete.length !== rows.length, hasErrors: records.some(r => r.error !== null), retriedRecords: records.filter(r => r.retried).length } },
    systems, byTier, scatter: systems.map(s => ({ system: s.system, name: s.name, x: s.avgCostUsd, y: s.accuracy })), comparisons, highlight,
    explorer: { rows, allWrong: complete.filter(r => hits(r) === 0).map(r => r.id), onlyOneRight: complete.filter(r => hits(r) === 1).map(r => r.id),
      withErrors: rows.filter(r => Object.values(r.outcomes).some(o => o.error !== null)).map(r => r.id) }
  };
}
export type BenchmarkView = ReturnType<typeof buildView>;
