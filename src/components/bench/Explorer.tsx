"use client";
import { useState } from "react";
import type { BenchmarkView } from "@/bench/view";

type Props = { explorer: BenchmarkView["explorer"]; systems: { system: BenchmarkView["systems"][number]["system"]; name: string }[] };
export function Explorer({ explorer, systems }: Props) {
  const [filter, setFilter] = useState("All"), [search, setSearch] = useState(""), [limit, setLimit] = useState(100);
  const rows = explorer.rows.filter(row => {
    const outcomes = Object.values(row.outcomes);
    const match = filter === "All" || filter.toLowerCase() === row.tier ||
      (filter === "All systems wrong" && explorer.allWrong.includes(row.id)) ||
      (filter === "Systems disagree" && outcomes.some(o => o.correct) && outcomes.some(o => !o.correct)) ||
      (filter === "Errors" && explorer.withErrors.includes(row.id));
    return match && row.query.toLowerCase().includes(search.toLowerCase());
  });
  return <section className="panel"><h2>Query explorer</h2>
    <label>Search queries <input type="search" value={search} onChange={e => { setSearch(e.target.value); setLimit(100); }} /></label>
    <div className="examples">{["All","Easy","Moderate","Hard","All systems wrong","Systems disagree","Errors"].map(f =>
      <button key={f} aria-pressed={f === filter} onClick={() => { setFilter(f); setLimit(100); }}>{f}</button>)}</div>
    <p>{rows.length} matching queries</p>
    {rows.slice(0, limit).map(r => <details key={r.id}><summary>{r.id} · {r.tier} · {r.query.length > 90 ? r.query.slice(0,90) + "…" : r.query}
      <span className="outcomes">{systems.map(s => { const o = r.outcomes[s.system]; return <span className="badge" key={s.system}>{s.name} · {o ? (o.error !== null ? "Error" : o.correct ? "Correct" : "Wrong") + " · $" + o.costUsd.toFixed(6) : "Missing"}</span>; })}</span></summary>
      <p>{r.query}</p><p><strong>Gold answer</strong> {r.gold}</p>{systems.map(s => { const o = r.outcomes[s.system]; return <p className="answer" key={s.system}><strong>{s.name}</strong> {o?.error ?? o?.answer ?? "Missing"}</p>; })}</details>)}
    {limit < rows.length && <button className="stop" onClick={() => setLimit(limit + 100)}>Show more</button>}</section>;
}
