"use client";

import { useState } from "react";
import type { Mode } from "@/lib/runState";

const examples = [
  ["Greeting", "Hello!"],
  ["Transfer fees", "If I transfer 2500 dollars internationally, how much is the fee and what is the total I pay?"],
  ["Unauthorized transfer", "Someone made an unauthorized transfer from my account, what should I do?"],
];

export function QueryPanel({ running, run, stop }: {
  running: boolean; run: (query: string, mode: Mode, demo: boolean) => void; stop: () => void;
}) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<Mode>("adaptive");
  const [demo, setDemo] = useState(false);
  const submit = () => { if (!running && query.trim()) run(query, mode, mode === "adaptive" && demo); };
  return <form className="panel query-panel" onSubmit={e => { e.preventDefault(); submit(); }}>
    <h2><label htmlFor="query">Query</label></h2>
    <div className="examples"><span>Try</span>{examples.map(([label, text]) =>
      <button type="button" key={label} title={text} disabled={running} onClick={() => setQuery(text)}>{label}</button>)}</div>
    <div className="input-wrap"><textarea id="query" value={query} maxLength={500} disabled={running}
      placeholder="Ask a PayNest banking question…" onChange={e => setQuery(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } }} />
      <span className="counter">{query.length} / 500</span></div>
    <div className="controls"><label>Routing mode<select value={mode} disabled={running} onChange={e => setMode(e.target.value as Mode)}>
      <option value="adaptive">NeuroRoute adaptive</option><option value="fast">Always fast</option>
      <option value="standard">Always standard</option><option value="deep">Always deep (baseline)</option></select></label>
      <button className="primary" disabled={running || !query.trim()}>Run query <span aria-hidden>→</span></button>
      {running && <button className="stop" type="button" onClick={stop}>Stop</button>}</div>
    {mode === "adaptive" && <div className="demo"><label><input type="checkbox" checked={demo} disabled={running} onChange={e => setDemo(e.target.checked)} /> Demo escalation</label>
      <small>Raises the required confidence to 99% on fast and standard paths.</small></div>}
  </form>;
}
