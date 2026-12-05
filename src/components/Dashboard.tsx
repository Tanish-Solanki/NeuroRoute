"use client";

import { useRun } from "./useRun";
import { QueryPanel } from "./QueryPanel";
import { PipelineView } from "./PipelineView";
import { WhyThisRoute, MetricsCards, AnswerCard, TracePanel } from "./RunPanels";

export function Dashboard() {
  const { state, run, stop } = useRun();
  const last = state.escalations.at(-1);
  const status = state.stopped ? "Stopped" : state.status === "running" && last ? "Escalated to " + last.to :
    { idle: "Ready", running: "Running", done: "Done", error: "Error" }[state.status];
  return <main className="shell"><header><div className="identity"><span className="mark" aria-hidden>⌁</span><h1>NeuroRoute</h1></div>
    <p>Ask a banking question and follow the decisions behind the answer.</p><div className="header-meta"><span className={`badge ${state.status}`} role="status" aria-live="polite"><i />{status}</span>
      <small>Costs are calculated at list prices.</small></div></header>
    <div className="dashboard"><QueryPanel running={state.status === "running"} run={run} stop={stop} />
      <PipelineView state={state} /><AnswerCard state={state} /><WhyThisRoute state={state} /><MetricsCards state={state} />
      <TracePanel state={state} /></div></main>;
}
