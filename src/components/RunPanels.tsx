import type { RunState } from "@/lib/runState";

const decisions = {
  rules_confident: "Routing rules recognized a clear case.", llm: "A model scored this query for routing.",
  rules_fallback: "The estimator was unavailable, so routing rules scored this query.", rules_only: "Rules-only mode scored this query.",
};

export function WhyThisRoute({ state }: { state: RunState }) {
  const e = state.estimate;
  return <section className="panel"><h2>Why this route?</h2>
    {e ? <><p>{e.decision && decisions[e.decision]}</p>
      {(["difficulty","risk"] as const).map(key => <div className="score-row" key={key}><span>{key}</span><div className="meter"><i style={{ width: e[key] * 100 + "%" }} /></div><strong>{e[key].toFixed(2)}</strong></div>)}
      <p>Calculator needed: {e.needsTool ? "yes" : "no"}</p><ul>{e.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul></> :
      <p className="subtle">{state.mode === "adaptive" ? "Estimator signals appear here when a query runs." : "Fixed mode skips estimation and confidence checks."}</p>}
    {state.plan && <p className="route-reason">{state.plan.reason}</p>}</section>;
}

export function MetricsCards({ state }: { state: RunState }) {
  const t = state.totals;
  const cachedRun = !!state.final && t.calls > 0 && state.attempts.every(a => a.steps.every(s => s.name.startsWith("tool:") || s.cached));
  const metrics = [
    ["Total cost", "$" + t.costUsd.toFixed(6)], ["Model time", (t.modelLatencyMs / 1000).toFixed(2) + " s"],
    ["Tokens in / out", t.inputTokens + " / " + t.outputTokens], ["Model calls", t.calls],
    ["Escalations", state.escalations.length], ["Final confidence", state.final?.confidence == null ? "—" : Math.round(state.final.confidence * 100) + "%"],
  ];
  return <section className="panel"><div className="panel-title"><h2>Run metrics</h2><span className="mono subtle">Wall-clock {(state.elapsedMs / 1000).toFixed(1)} s</span></div>
    <dl className="metrics">{metrics.map(([name,value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd>
      {name === "Model time" && <small>sum of model calls; cached calls show their original time</small>}</div>)}</dl>
    {cachedRun && <span className="badge">cached run</span>}
    {state.final?.needsReview && <span className="badge abandoned">Needs review</span>}</section>;
}

export function AnswerCard({ state }: { state: RunState }) {
  const answer = state.final?.answer.trim();
  const noEvidence = state.attempts.find(a => a.confidence?.parts?.mode === "no_evidence")?.confidence;
  const reason = state.final?.reviewReason ?? (noEvidence?.abstained ? "The answer acknowledges that the information is unavailable." : "The retrieved passages do not support this answer.");
  return <section className="panel full"><div className="panel-title"><h2>Final answer</h2>{state.final && <span className="badge done">{state.final.pathTaken} path</span>}</div>
    {(state.final?.reviewReason || noEvidence) && <p className="route-reason" role="status"><strong>{noEvidence ? "No matching knowledge found" : "Review recommended"}</strong><br />{reason}</p>}
    {state.error ? <div className="error-box"><strong>{state.error}</strong>{state.details && <details><summary>Error details</summary><pre>{state.details}</pre></details>}</div> :
      <p className={answer && answer !== "(empty response)" ? "answer" : "subtle"}>{answer && answer !== "(empty response)" ? answer : state.stopped ? "Run stopped." : state.final ? "The model returned an empty answer." : "Waiting for a completed run."}</p>}</section>;
}

export function TracePanel({ state }: { state: RunState }) {
  return <section className="panel full"><h2>Step trace</h2><div className="table-wrap"><table>
    <thead><tr>{["Step","Model","Tokens in / out","Latency","Cost","Cache"].map(h => <th key={h}>{h}</th>)}</tr></thead>
    <tbody>{state.attempts.flatMap(a => a.steps.map((s,i) => <tr className={a.state === "abandoned" ? "dim" : ""} key={a.path + i}>
      <td><strong>{s.name}</strong><small>{a.path}{a.state === "abandoned" && " · abandoned"}</small>{s.note && <small>{s.note}</small>}</td>
      <td>{s.model}</td><td>{s.inputTokens} / {s.outputTokens}</td><td>{s.latencyMs.toFixed(s.name.startsWith("tool:") ? 2 : 0)} ms</td>
      <td>${s.costUsd.toFixed(6)}</td><td>{s.cached ? <span className="badge">cached</span> : "—"}</td></tr>))}
      {!state.totals.calls && !state.attempts.some(a => a.steps.length) && <tr><td colSpan={6} className="subtle">Model and tool calls appear in execution order.</td></tr>}</tbody></table></div></section>;
}
