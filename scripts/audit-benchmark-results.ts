import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { Query } from "../src/bench/schema";
import { normalizeText } from "../src/bench/scoring";
import { buildView } from "../src/bench/view";
import { loadRun } from "../src/lib/benchLoader";

async function audit() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { check: { type: "boolean" } } });
  if (positionals.length !== 1) throw new Error("Usage: bench:audit -- <run-folder-name> [--check]");
  const run = await loadRun(positionals[0]);
  if (!run.ok) throw new Error(run.reason);
  const { records, summary } = run;
  const { systems, explorer } = buildView(summary, records);
  if (values.check) { console.log("audit check OK"); return; }
  const dataset = (await readFile("data/benchmark.jsonl", "utf8")).trim().split(/\r?\n/).map(s => Query.parse(JSON.parse(s)));
  const keys = new Map(dataset.map(q => [q.id, q.must_include]));
  const tokens = (id: string) => {
    const result = keys.get(id);
    if (!result) throw new Error("Missing benchmark key for " + id);
    return result;
  };
  console.log("RUN", positionals[0], "split", summary.meta.split, "queries", summary.meta.queryCount, "systems", systems.map(s => s.name).join(", "), "mock", summary.meta.mock);
  console.log("\nERRORS");
  for (const s of systems) console.log(s.name, s.errors);
  for (const r of records.filter(r => r.error !== null)) console.log(r.system, r.id, r.error, "retried", r.retried ?? false);
  console.log("\nALL-WRONG");
  for (const id of explorer.allWrong) {
    const rows = records.filter(r => r.id === id);
    console.log(id, rows[0].query, "\n  gold:", rows[0].gold, "\n  must_include:", JSON.stringify(tokens(id)));
    for (const r of rows) console.log(" ", r.system, r.answer.slice(0, 200), "\n   found:", JSON.stringify(tokens(id).filter(t => normalizeText(r.answer).includes(normalizeText(t)))));
  }
  console.log("\nONLY-ONE-RIGHT");
  for (const id of explorer.onlyOneRight) console.log(id, records.find(r => r.id === id && r.correct && r.error === null)!.system);
  console.log("\nPARTIAL");
  const partial = records.filter(r => r.coverage > 0 && r.coverage < 1);
  for (const r of partial) console.log(r.system, r.id, "missing:", JSON.stringify(tokens(r.id).filter(t => !normalizeText(r.answer).includes(normalizeText(t)))));
  console.log("\nErrors:", records.filter(r => r.error !== null).length, "All wrong:", explorer.allWrong.length, "Only one right:", explorer.onlyOneRight.length, "Partial records:", partial.length);
  console.log("If an answer is clearly right but marked wrong, fix must_include in data/benchmark.jsonl, run npm run bench:check, then re-run only that query's pairs.");
}
audit().catch(error => { console.error(error.message); process.exitCode = 1; });
