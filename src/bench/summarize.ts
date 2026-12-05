import { names, type BenchRecord, type RunMeta, type Summary, type System } from "./schema";
import { mean, percentile, wilson95 } from "./stats";

const correct = (r: BenchRecord) => r.error === null && r.correct;

function group(rows: BenchRecord[]) {
  const n = rows.length, hits = rows.filter(correct).length;
  const good = rows.filter(r => r.error === null);
  const times = good.map(r => r.modelLatencyMs);
  const cost = rows.reduce((sum, r) => sum + r.costUsd, 0);
  const rate = (count: number) => n ? count / n : null;
  const pathDistribution = { fast: 0, standard: 0, deep: 0 };
  for (const r of rows) if (r.pathTaken) pathDistribution[r.pathTaken]++;
  return {
    n, errors: n - good.length, accuracy: rate(hits), wilson95: wilson95(hits, n),
    meanCoverage: mean(rows.map(r => r.error === null ? r.coverage : 0)), totalCostUsd: cost, avgCostUsd: rate(cost),
    costPerCorrectUsd: hits ? cost / hits : null, avgModelLatencyMs: mean(times), p50: percentile(times, 50), p90: percentile(times, 90),
    avgModelCalls: mean(rows.map(r => r.modelCalls)), escalationRate: rate(rows.filter(r => r.escalations).length),
    needsReviewRate: rate(rows.filter(r => r.needsReview).length), abstainRate: rate(rows.filter(r => r.abstained).length), pathDistribution
  };
}

export function summarize(rows: BenchRecord[], meta: RunMeta): Summary {
  const systems = meta.systems.map(system => {
    const subset = rows.filter(r => r.system === system);
    return {
      system, overall: group(subset), perTier: {
        easy: group(subset.filter(r => r.tier === "easy")),
        moderate: group(subset.filter(r => r.tier === "moderate")), hard: group(subset.filter(r => r.tier === "hard"))
      }
    };
  });
  const adaptive = rows.filter(r => r.system === "neuroroute");
  const comparisons: Summary["comparisons"] = [];
  for (const baseline of ["large", "medium"] as const) {
    const paired = new Map(rows.filter(r => r.system === baseline).map(r => [r.id, r]));
    if (!adaptive.length || paired.size !== adaptive.length || !adaptive.every(r => paired.has(r.id))) continue;
    let onlyNeuroRouteCorrect = 0, onlyBaselineCorrect = 0, baseCost = 0, routerCost = 0;
    for (const r of adaptive) {
      const other = paired.get(r.id)!;
      onlyNeuroRouteCorrect += Number(correct(r) && !correct(other));
      onlyBaselineCorrect += Number(!correct(r) && correct(other));
      routerCost += r.costUsd;
      baseCost += other.costUsd;
    }
    comparisons.push({
      baseline, n: adaptive.length, costSavingsPct: baseCost ? 100 * (1 - routerCost / baseCost) : null,
      accuracyDeltaPoints: 100 * (onlyNeuroRouteCorrect - onlyBaselineCorrect) / adaptive.length, onlyNeuroRouteCorrect, onlyBaselineCorrect
    });
  }
  const c = comparisons[0];
  let headline = `${rows.length} system-query records across ${systems.length} selected systems`;
  if (c && c.costSavingsPct !== null) headline = `NeuroRoute cost ${Math.abs(c.costSavingsPct).toFixed(1)}% ${c.costSavingsPct < 0 ? "more" : "less"} than ${names[c.baseline]} with accuracy ${c.accuracyDeltaPoints >= 0 ? "+" : ""}${c.accuracyDeltaPoints.toFixed(1)} points (n=${c.n})`;
  if (c?.costSavingsPct === 0) headline = `NeuroRoute and ${names[c.baseline]} cost the same with an accuracy difference of ${c.accuracyDeltaPoints.toFixed(1)} points (n=${c.n})`;
  const expectedPairs = meta.queryCount * meta.systems.length;
  const errors = rows.filter(r => r.error !== null).length;
  if (rows.length !== expectedPairs) headline = "Incomplete benchmark: " + rows.length + " of " + expectedPairs + " planned pairs recorded";
  else if (errors) headline = "Benchmark includes " + errors + " execution errors across " + rows.length + " pairs";
  return {
    version: 1, meta: { ...meta, retriedRecords: rows.filter(r => r.retried).length }, systems, comparisons, headline,
    caveats: [...(systems.some(s => s.overall.n < 30) ? ["n is small, so accuracy intervals are wide"] : []),
      ...(meta.mock ? ["Model answers, latency and costs are simulated. No provider calls were made."] :
        ["costs are calculated at list prices; actual spend was on the free tier", "latency comes from the free tier and varies"])],
    failures: adaptive.filter(r => !correct(r)).map(({ id, gold, answer, pathsTried }) => ({ id, gold, answer, pathsTried }))
  };
}

export function pendingPairs(ids: string[], systems: System[], done: ReadonlySet<string>, retry: ReadonlySet<string> = new Set()) {
  return ids.flatMap(id => systems.filter(system => !done.has(system + "/" + id) || retry.has(system + "/" + id)).map(system => ({ id, system })));
}

export function markdown(s: Summary) {
  const fmt = (n: number | null, digits: number) => n === null ? "—" : n.toFixed(digits);
  const pct = (n: number | null) => n === null ? "—" : (n * 100).toFixed(1) + "%";
  const lines = [s.meta.mock ? "# Simulated benchmark (mock)" : "# Benchmark results", "", s.headline, "",
    "| System | n | Accuracy (95% Wilson) | Avg USD | Total USD | p50 ms | p90 ms | Escalated |",
    "|---|---:|---|---:|---:|---:|---:|---:|"];
  for (const { system, overall: g } of s.systems) {
    const interval = g.wilson95?.map(pct).join("–") ?? "—";
    lines.push(`| ${names[system]} | ${g.n} | ${pct(g.accuracy)} (${interval}) | ${fmt(g.avgCostUsd, 6)} | ${fmt(g.totalCostUsd, 6)} | ${fmt(g.p50, 0)} | ${fmt(g.p90, 0)} | ${pct(g.escalationRate)} |`);
  }
  lines.push("", "## Paired comparisons", "");
  for (const c of s.comparisons) lines.push(`- Against ${names[c.baseline]} (n=${c.n}): savings ${fmt(c.costSavingsPct, 1)}%, accuracy difference ${c.accuracyDeltaPoints.toFixed(1)} points, only NeuroRoute correct ${c.onlyNeuroRouteCorrect}, only baseline correct ${c.onlyBaselineCorrect}.`);
  if (!s.comparisons.length) lines.push("No paired comparison available.");
  lines.push("", "## Caveats", "", ...s.caveats.map(c => "- " + c), "", "## Incorrect NeuroRoute queries", "",
    s.failures.map(r => r.id).join(", ") || "None.", "");
  return lines.join("\n");
}
