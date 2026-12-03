import type { ReactNode } from "react";
import type { BenchmarkView } from "@/bench/view";
import { names } from "@/bench/schema";

export const pct = (v: number | null) => v === null ? "—" : (100*v).toFixed(1) + "%";
export const usd = (v: number | null) => v === null ? "—" : "$" + v.toFixed(6);
export const num = (v: number | null) => v === null ? "—" : String(Math.round(v * 10) / 10);

export function DataTable({title, columns, rows}: {title: string; columns: string[]; rows: string[][]}) {
  return <div className="table-wrap"><table><caption>{title}</caption><thead><tr>{columns.map(c => <th scope="col" key={c}>{c}</th>)}</tr></thead>
    <tbody>{rows.map(([name,...cells]) => <tr key={name}><th scope="row">{name}</th>{cells.map((value,i) => <td key={i}>{value}</td>)}</tr>)}</tbody></table></div>;
}

function Chart({title, note, height, columns, rows, children}: {title:string; note?:string; height:number; columns:string[]; rows:string[][]; children:ReactNode}) {
  return <article className="panel"><h3>{title}</h3>{note && <p>{note}</p>}
    <svg role="img" viewBox={"0 0 620 " + height} aria-label={title + ". " + rows.map(([name,...cells]) => name + ": " + cells.map((v,i) => columns[i+1] + " " + v).join(", ")).join(". ")}>
      <title>{title}</title>{children}</svg><details><summary>Show data table</summary><DataTable title={title} columns={columns} rows={rows}/></details></article>;
}

type Bar = { label: string; value: number | null; text: string; interval?: [number,number] | null; group?: string };
function Bars({title, unit, bars, note, max}: {title:string; unit:string; bars:Bar[]; note?:string; max:number}) {
  const scale = (v:number) => 194*v/(max || 1);
  return <Chart title={title} note={note} columns={["System",unit]} rows={bars.map(b => [b.label,b.text])} height={bars.length*34+14}>
    {bars.map((b,i) => { const y = 20+i*34; return <g key={b.label}>
      {b.group && bars[i-1]?.group !== b.group && <line x1="0" x2="610" y1={y-17} y2={y-17} stroke="var(--line)"/>}
      <text x="0" y={y+4}>{b.label}</text>{b.value !== null && <rect x="200" y={y-7} width={scale(b.value)} height="14" fill="var(--accent)"/>}
      {b.interval && <path d={`M${200+scale(b.interval[0])} ${y+9}v6m0 -3H${200+scale(b.interval[1])}m0 -3v6`} stroke="currentColor" fill="none"/>}
      <text x="405" y={y+4}>{b.text}</text></g>; })}</Chart>;
}

function Scatter({view}: {view:BenchmarkView}) {
  const points = view.scatter.filter(p => p.x !== null && p.y !== null);
  const max = Math.max(...points.map(p => p.x!),0);
  return <Chart title="Cost against accuracy" note="closer to the top left is better" height={235} columns={["System","Average USD","Accuracy"]} rows={view.scatter.map(p => [p.name,usd(p.x),pct(p.y)])}>
    <path d="M65 18V190H290" stroke="currentColor" fill="none"/><text x="0" y="25">100%</text><text x="20" y="190">0%</text><text x="60" y="215">$0</text><text x="222" y="215">{usd(max)}</text>
    {points.map((p,i) => { const x=65+220*p.x!/(max || 1), y=190-172*p.y!, labelY=28+36*i;
      return <g key={p.system}><path d={`M${x} ${y} L308 ${labelY}`} stroke="var(--muted)" fill="none"/>
        {p.system==="neuroroute" ? <path d={`M${x} ${y-6}l6 6 -6 6 -6 -6z`} fill="var(--accent)"/> : <circle cx={x} cy={y} r="4" fill="currentColor"/>}
        <text x="312" y={labelY}>{p.name}</text><text x="312" y={labelY+15}>{usd(p.x)} · {pct(p.y)}</text></g>;
    })}</Chart>;
}

function Paths({view}: {view:BenchmarkView}) {
  const router=view.systems.find(s => s.system==="neuroroute");
  if (!router?.n) return null;
  const entries=Object.entries(router.pathDistribution);
  const total=entries.reduce((sum,[,n]) => sum+n,0);
  const rows=entries.map(([path,n]) => [path,String(n),pct(total ? n/total : null)]);
  const fills=["var(--accent)","var(--warn)","var(--muted)"];
  return <Chart title="NeuroRoute paths" note="Percentages use queries with a recorded final path." columns={["Path","Queries","Share"]} rows={rows} height={100}>
    {entries.map(([path,n],i) => { const start=entries.slice(0,i).reduce((sum,[,count]) => sum+count,0);
      return <g key={path}><rect x={600*start/(total||1)} y="12" height="28" width={600*n/(total||1)} fill={fills[i]}/>
        <text x={200*i} y="73">{path} · {n} ({rows[i][2]})</text></g>; })}</Chart>;
}

export function Charts({view}: {view: BenchmarkView}) {
  const {systems}=view;
  const times=systems.flatMap(s => (["p50","p90"] as const).map(k => ({label:s.name+" "+k,value:s[k],text:num(s[k])+" ms",group:s.system})));
  return <section><h2>Charts</h2><div className="chart-grid">
    <Bars title="Accuracy with 95% Wilson intervals" unit="Accuracy (interval)" max={1} bars={systems.map(s => ({label:s.name,value:s.accuracy,interval:s.wilson95,text:pct(s.accuracy)+" ("+(s.wilson95?.map(pct).join("–") ?? "—")+")"}))}/>
    <Bars title="Average cost per query" unit="Average USD" max={Math.max(...systems.map(s => s.avgCostUsd ?? 0))} bars={systems.map(s => ({label:s.name,value:s.avgCostUsd,text:usd(s.avgCostUsd)}))}/>
    <Scatter view={view}/><Bars title="Accuracy by tier" unit="Accuracy and sample size" max={1} bars={view.byTier.map(t => ({label:t.tier+" · "+names[t.system],value:t.accuracy,text:pct(t.accuracy)+" (n="+t.n+")",group:t.tier}))}/>
    <Paths view={view}/><Bars title="Model latency" unit="Milliseconds" note="free-tier latency varies; model time, cached calls show original time" max={Math.max(...times.map(t => t.value ?? 0))} bars={times}/>
  </div></section>;
}
