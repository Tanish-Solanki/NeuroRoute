import type { RunState, Attempt } from "@/lib/runState";

const paths = ["fast", "standard", "deep"] as const;
function ConfidenceMeter({ attempt }: { attempt: Attempt }) {
  const c = attempt.confidence;
  if (!c) return null;
  return <div className="confidence"><strong>{Math.round(c.score * 100)}% confidence</strong>
    <div className="meter" aria-label={`Confidence ${c.score}, threshold ${c.threshold}`}><i style={{ width: c.score * 100 + "%" }} />
      <b style={{ left: c.threshold * 100 + "%" }} /></div>
    {c.parts?.mode === "chitchat" ? <span className="badge">chit-chat</span> : <>
      {c.parts?.mode === "no_evidence" && <span className="badge">no matching knowledge</span>}
      <small>Target {Math.round(c.threshold * 100)}% · Grounding {c.parts?.grounding?.toFixed(2) ?? "—"} · Retrieval {c.parts?.retrieval?.toFixed(2) ?? "—"} · {c.parts?.verifier == null ? "No verifier" : "Verifier " + c.parts.verifier.toFixed(2)}</small>
    </>}
  </div>;
}

export function PipelineView({ state }: { state: RunState }) {
  const adaptive = state.mode === "adaptive";
  const routerState = state.estimate ? "done" : state.status === "running" && adaptive ? "running" : "idle";
  return <section className="panel pipeline"><h2>Routing pipeline</h2>
    <div className="board"><div className="router-pair">
      <div className={`route-box ${routerState}`}><strong>Estimator</strong><small>{adaptive ? routerState : "skipped"}</small></div>
      <div className={`route-box ${state.plan ? "done" : "idle"}`}><strong>Planner</strong><small>{state.plan ? "done" : "idle"}</small></div>
    </div>{paths.map((path, index) => {
      const attempt = state.attempts.find(a => a.path === path);
      const model = attempt?.steps.find(s => s.name === "answer")?.model;
      const status = attempt?.state ?? "idle";
      return <div className={`path-node ${status}`} key={path}>
        <span className="path-icon" aria-hidden>{["↗","⇉","✳"][index]}</span>
        <h3>{path}</h3><small title={model}>{model?.replace(/^[^:]+:/, "") ?? ["Small tier","Medium tier","Large tier"][index]}</small>
        <span className={`badge ${status}`}><i />{status}</span>
        {attempt && <ConfidenceMeter attempt={attempt} />}
      </div>;
    })}</div>
    {state.escalations.map(e => <div className="connector" key={e.from}><strong>{e.from} → {e.to}</strong> {e.reason}</div>)}
  </section>;
}
