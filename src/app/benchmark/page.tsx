import { Suspense } from "react";
import Link from "next/link";
import { resolveRunName } from "@/bench/runDir";
import { names } from "@/bench/schema";
import { buildView } from "@/bench/view";
import { listRuns, loadRun } from "@/lib/benchLoader";
import { Charts, DataTable, num, pct, usd } from "@/components/bench/Charts";
import { Explorer } from "@/components/bench/Explorer";

export const metadata = { title: "NeuroRoute benchmark" };
type Props = { searchParams: Promise<{ run?: string | string[] }> };

async function Results({searchParams}: Props) {
  const requested = (await searchParams).run;
  let name = resolveRunName(requested ?? "latest");
  const [runs, selected] = await Promise.all([listRuns(), name ? loadRun(name) : null]);
  let run = selected;
  if (requested === undefined && selected && !selected.ok && process.env.LLM_MOCK === "1" && runs.some(r => r.name === "mock-check")) {
    name = "mock-check";
    run = await loadRun(name);
  }
  const selector = <details className="run-selector"><summary>Choose benchmark run · {name || "invalid"}</summary><nav className="bench-nav" aria-label="Benchmark runs"><strong>Runs</strong>{runs.map(r =>
    <Link key={r.name} aria-current={r.name===name ? "page" : undefined} href={"/benchmark?run="+encodeURIComponent(r.name)}>{r.name}{r.mock && " (mock)"}</Link>)}</nav></details>;
  if (run && !run.ok && run.reason === "no published benchmark yet") return <>{selector}<section className="panel"><h2>No published benchmark yet</h2><p>Publish a test run with <code>npm run bench -- --split test --yes --publish</code>.</p></section></>;
  let view;
  if (run?.ok) { try { view = buildView(run.summary, run.records); } catch { /* Render the same friendly invalid-file state. */ } }
  if (!view) return <>{selector}<section className="panel"><h2>Run unavailable</h2><p>{run && !run.ok ? run.reason : "invalid file"}</p><Link href="/benchmark">Back to benchmark</Link></section></>;
  const { systems, header: { meta, flags }, highlight } = view;
  const complete = systems.every(s => s.n === meta.queryCount) && !flags.differentIdSets;
  const errors = systems.reduce((sum,s) => sum+s.errors,0);
  const primary = view.comparisons.find(c => c.baseline === "large");
  return <>{selector}
    {meta.mock && <strong className="connector">MOCK DATA: simulated, not real results</strong>}
    {meta.split === "dev" && <p>Dev results are used for tuning; final claims should use the test split</p>}
    {meta.dirty === true && <p>run made from uncommitted code</p>}
    {flags.smallSample && <p>Small sample: at least one system has fewer than 30 queries.</p>}
    <section className="panel"><h2>{!complete ? "Incomplete benchmark" : errors ? "Benchmark includes execution failures" : view.header.headline}</h2>
      {(!complete || errors > 0) && <p>{run?.ok && run.records.length} of {meta.systems.length * meta.queryCount} planned pairs recorded · {errors} execution errors. Quality and cost comparisons are provisional.</p>}
      {complete && !errors && primary && <p>{meta.mock ? "Simulated test of the cost target" : "Cost target"}: {primary.costDeltaPct !== null && primary.costDeltaPct < 0 && primary.accuracyDeltaPoints >= -3 ? "met" : "not met"} on this sample. Target: lower mean cost than Always large, with an accuracy drop of at most 3 percentage points.</p>}
      {complete && !errors && highlight && <p>Lowest cost per correct answer: {highlight.name} · {usd(highlight.costPerCorrectUsd)}</p>}
      <ul>{view.header.caveats.map(c => <li key={c}>{c}</li>)}</ul></section>
    <section><h2>Paired comparisons</h2>{flags.differentIdSets && <p>Comparisons require matching query IDs.</p>}
      {!view.comparisons.length && <p>No paired comparisons available.</p>}
      <div className="chart-grid">{view.comparisons.map(c => <article className="panel" key={c.baseline}><h3>NeuroRoute vs {names[c.baseline]}</h3>
        <p>{c.interpretation}</p><p>right only for NeuroRoute: {c.onlyNeuroRouteCorrect}, right only for the baseline: {c.onlyBaselineCorrect}</p></article>)}</div></section>
    <Charts view={view}/><section className="panel"><h2>Systems</h2>
      <DataTable title="Overall results by system" columns={["System","n","Accuracy (95% Wilson)","Average cost","Total cost","Cost per correct","p50 ms","p90 ms","Average calls","Escalation","Needs review","Errors"]}
        rows={systems.map(s => [s.name,String(s.n),pct(s.accuracy)+" ("+(s.wilson95?.map(pct).join("–") ?? "—")+")",usd(s.avgCostUsd),usd(s.totalCostUsd),usd(s.costPerCorrectUsd),num(s.p50),num(s.p90),num(s.avgModelCalls),pct(s.escalationRate),pct(s.needsReviewRate),String(s.errors)])}/></section>
    <Explorer explorer={view.explorer} systems={systems.map(({system,name}) => ({system,name}))}/>
    <section className="panel"><h2>Run details</h2><DataTable title="Configured models and list prices per million tokens" columns={["Tier","Model","Input USD","Output USD","Thinking"]}
      rows={Object.entries(meta.models).map(([tier,m]) => [tier,m.model,String(m.priceIn),String(m.priceOut),m.thinking])}/>
      <dl className="metrics">{Object.entries({Split:meta.split, Queries:meta.queryCount, Created:meta.createdAt, Revision:meta.gitHash, Dirty:String(meta.dirty), Estimator:meta.estimator,
        "Retried records":flags.retriedRecords, ...meta.thresholds.confidenceThresholds, "No-evidence retrieval": meta.thresholds.noEvidenceRetrieval,"Maximum escalations":meta.thresholds.maxEscalations}).map(([k,v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <p>{meta.mock ? "Simulated costs use list prices. No provider calls or charges occurred." : "costs are calculated at list prices; actual spend was on the free tier"}</p></section></>;
}

export default function Benchmark(props: Props) {
  return <main className="shell benchmark"><header><h1>Benchmark results</h1></header><Suspense fallback={<p>Loading benchmark…</p>}><Results {...props}/></Suspense></main>;
}
