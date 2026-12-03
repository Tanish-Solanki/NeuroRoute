import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BenchRecord, Summary } from "../src/bench/schema";

const rows: { check: string; status: string; seconds: string }[] = [];
function check(name: string, operation: () => void) {
  const start = performance.now();
  let status = "PASS";
  try { operation(); } catch { status = "FAIL"; process.exitCode = 1; }
  rows.push({ check: name, status, seconds: ((performance.now() - start) / 1000).toFixed(2) });
}
const steps = ["lint", "typecheck", "selftest", "bench:check", "bench:mock", "bench:audit -- mock-check --check"];
if (!process.argv.includes("--skip-build")) steps.push("build");
for (const step of steps) check(step, () => {
  const result = spawnSync("npm run " + step, { shell: true, stdio: "inherit", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
  if (result.status !== 0) throw new Error(step);
});

const dir = "results/mock-check";
const summary = () => Summary.parse(JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")));
const records = () => readFileSync(join(dir, "results.jsonl"), "utf8").trim().split("\n").map(line => BenchRecord.parse(JSON.parse(line)));
function requireCheck(ok: boolean) { if (!ok) throw new Error("check failed"); }
check("mock summary schema", () => requireCheck(summary().meta.mock));
check("complete system-query pairs", () => {
  const { meta } = summary(), rows = records();
  const pairs = new Set(rows.map(r => r.system + "/" + r.id));
  requireCheck(rows.length === meta.queryCount * meta.systems.length && meta.queryIds.every(id => meta.systems.every(system => pairs.has(system + "/" + id))));
});
check("record and summary cost totals", () => {
  const rows = records();
  for (const { system, overall } of summary().systems) {
    const cost = rows.filter(r => r.system === system).reduce((n, r) => n + r.costUsd, 0);
    requireCheck(Math.abs(cost - overall.totalCostUsd) < 1e-9);
  }
});
check("nonnegative costs and times", () => requireCheck(records().every(r => r.costUsd >= 0 && r.modelLatencyMs >= 0 && r.wallClockMs >= 0)));
function tracked(...paths: string[]) {
  return execFileSync("git", ["ls-files", "-z", "--", ...paths], { encoding: "utf8" }).split("\0").filter(Boolean);
}
check("private files untracked", () => requireCheck(!tracked(".env.local", "cache", "logs", "results/mock-*").length));
check("no key prefix in mock results or tracked source", () => {
  const prefix = Buffer.from([65, 73, 122, 97]);
  const sources = tracked().filter(f => !/(^|\/)\.env(?:\.|$)|^(cache|logs)\//.test(f) && /\.(?:[cm]?[jt]sx?|css|md|jsonl?|ya?ml|html|sh|ps1|py)$/.test(f));
  const artifacts = readdirSync(dir, { withFileTypes: true }).filter(f => f.isFile()).map(f => join(dir, f.name));
  requireCheck([...sources, ...artifacts].every(f => !readFileSync(f).includes(prefix)));
});
console.table(rows);
