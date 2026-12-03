import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { BenchRecord, Query, RunMeta, Summary, System } from "../src/bench/schema";
import { scoreAnswer } from "../src/bench/scoring";
import { markdown, pendingPairs, summarize } from "../src/bench/summarize";
import type { PathName, StepEvent } from "../src/core/types";

const fixedPaths: Partial<Record<System, PathName>> = { small: "fast", medium: "standard", large: "deep" };

function git(...args: string[]) {
  try { return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return "unknown"; }
}

function writeAtomic(file: string, contents: string) {
  writeFileSync(file + ".tmp", contents);
  renameSync(file + ".tmp", file);
}

async function main() {
  const { values } = parseArgs({
    options: {
      split: { type: "string", default: "test" }, systems: { type: "string", default: "small,medium,large,neuroroute" },
      limit: { type: "string" }, ids: { type: "string" }, "delay-ms": { type: "string" }, "run-id": { type: "string" },
      "retry-errors": { type: "boolean" }, resume: { type: "boolean" }, yes: { type: "boolean" }, mock: { type: "boolean" }, publish: { type: "boolean" },
    }
  });
  if (values.mock) process.env.LLM_MOCK = "1";
  else (await import("dotenv")).config({ path: ".env.local", quiet: true });
  const mock = process.env.LLM_MOCK === "1";
  if (mock && values.publish) throw new Error("Publishing simulated data is disabled.");
  const split = z.enum(["dev", "test", "all"]).parse(values.split);
  const systems = [...new Set(values.systems.split(",").map(s => System.parse(s)))];
  const limit = z.coerce.number().int().positive().optional().parse(values.limit);
  const pause = z.coerce.number().int().nonnegative().parse(values["delay-ms"] ?? (mock ? 0 : 1500));
  const resume = values.resume || values["retry-errors"];
  if (resume && !values["run-id"]) throw new Error("Resume requires --run-id.");
  const runId = values["run-id"] ?? new Date().toISOString().replace(/[:.]/g, "-");
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(runId) || /^(latest$|mock-|con$|prn$|aux$|nul$|(?:com|lpt)\d$)/i.test(runId)) throw new Error("Invalid or reserved run id.");
  const all = readFileSync("data/benchmark.jsonl", "utf8").trim().split(/\r?\n/).map(l => Query.parse(JSON.parse(l)));
  const ids = values.ids?.split(",");
  let queries = all.filter(q => (split === "all" || q.split === split) && (!ids || ids.includes(q.id)));
  if (ids?.some(id => !queries.some(q => q.id === id))) throw new Error("Unknown id or id outside selected split.");
  queries = queries.slice(0, limit);
  if (!queries.length) throw new Error("No queries selected.");
  const typical = systems.reduce((n, s) => n + (s === "large" || s.startsWith("neuroroute") ? 2 : 1), 0) * queries.length;
  const worst = systems.reduce((n, s) => n + (s === "large" ? 3 : s.startsWith("neuroroute") ? 8 : 1), 0) * queries.length;
  console.log(`${mock ? "MOCK" : "LIVE"}: ${queries.length} queries × ${systems.join(", ")}. Estimated calls: typical ${typical}, upper plan ${worst} (provider retries may add attempts to fixed baselines).`);
  if (!values.mock && !values.yes) { console.log("Preview only. Add --yes to run or --mock to simulate."); return; }

  const { getTierConfig, getThinking, confidenceThresholds, noEvidenceRetrieval, maxEscalations } = await import("../src/core/config");
  const { runToResult } = await import("../src/core/orchestrator");
  const { redactSecrets, describeError } = await import("../src/core/errors");
  const safeJson = (value: unknown, pretty = false) => JSON.stringify(value, (_, v: unknown) => typeof v === "string" ? redactSecrets(v) : v, pretty ? 2 : undefined);
  const model = (tier: "small" | "medium" | "large") => {
    const { model, priceIn, priceOut } = getTierConfig(tier);
    return { model: redactSecrets(model), priceIn, priceOut, thinking: getThinking(tier) };
  };
  const status = git("status", "--porcelain");
  let meta = RunMeta.parse({
    version: 1, runId, createdAt: new Date().toISOString(), mock, split, systems,
    gitHash: git("rev-parse", "--short", "HEAD"), dirty: status === "unknown" ? "unknown" : Boolean(status),
    models: { small: model("small"), medium: model("medium"), large: model("large") }, thresholds: { confidenceThresholds, noEvidenceRetrieval, maxEscalations },
    estimator: process.env.ESTIMATOR ?? "hybrid", queryCount: queries.length, queryIds: queries.map(q => q.id)
  });
  const folder = join("results", (mock ? "mock-" : "") + runId);
  const file = join(folder, "results.jsonl"), manifest = join(folder, "meta.json");
  mkdirSync("results", { recursive: true });
  const repeatCheck = mock && runId === "check" && !resume;
  if (!repeatCheck && !resume) mkdirSync(folder);
  else if (repeatCheck) mkdirSync(folder, { recursive: true });
  const records: BenchRecord[] = [];
  if (resume) {
    const previous = RunMeta.parse(JSON.parse(readFileSync(manifest, "utf8")));
    const settings = (m: RunMeta) => JSON.stringify([m.mock, m.systems, m.split, m.queryIds, m.models, m.thresholds, m.estimator, m.gitHash]);
    if (settings(previous) !== settings(meta)) throw new Error("Resume settings or revision differ from the original run.");
    meta = previous;
    const contents = readFileSync(file, "utf8");
    const lines = contents.split("\n");
    const tail = lines.pop()!;
    for (const line of lines) records.push(BenchRecord.parse(JSON.parse(line)));
    if (tail) {
      // An interrupted append may leave a partial final line.
      let last: unknown;
      try { last = JSON.parse(tail); } catch { writeAtomic(file, contents.slice(0, -tail.length)); }
      if (last !== undefined) { records.push(BenchRecord.parse(last)); appendFileSync(file, "\n"); }
    }
  } else {
    writeAtomic(manifest, safeJson(meta, true));
    writeAtomic(file, "");
  }
  const byId = new Map(queries.map(q => [q.id, q]));
  const done = new Set(records.map(r => r.system + "/" + r.id));
  if (done.size !== records.length || records.some(r => r.runId !== runId || !byId.has(r.id) || !systems.includes(r.system))) throw new Error("Invalid existing record pairs.");
  const retries = new Set(records.filter(r => values["retry-errors"] && r.error !== null).map(r => r.system + "/" + r.id));
  const pending = pendingPairs(meta.queryIds, systems, done, retries)
    .filter(p => !values["retry-errors"] || values.resume || retries.has(p.system + "/" + p.id));
  if (values["retry-errors"]) console.log(`Retrying ${retries.size} errored pairs.`);
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.on("SIGINT", interrupt);
  let streak = 0;
  let processed = 0;
  const total = queries.length * systems.length;
  try {
    for (const [index, { id, system }] of pending.entries()) {
      if (index && pause) await delay(pause, undefined, { signal: stop.signal }).catch(e => { if (!stop.signal.aborted) throw e; });
      if (stop.signal.aborted) break;
      const q = byId.get(id)!;
      const forcePath = fixedPaths[system];
      const row: BenchRecord = {
        runId, system, id, tier: q.tier, split: q.split, computed: q.computed, query: q.query, gold: q.gold,
        answer: "", correct: false, coverage: 0, abstained: false, costUsd: 0, inputTokens: 0, outputTokens: 0, modelLatencyMs: 0, wallClockMs: 0,
        modelCalls: 0, cachedCalls: 0, pathTaken: null, pathsTried: [], escalations: 0, confidence: null, needsReview: false, reviewReason: null, estimatorDecision: null, error: null
      };
      const start = performance.now();
      const visit = (e: StepEvent) => {
        if (e.type === "estimate") row.estimatorDecision = e.estimate.decision ?? null;
        if (e.type === "plan") row.pathsTried.push(e.plan.path);
        if (e.type === "escalate") { row.escalations++; row.pathsTried.push(e.to); }
        if (e.type === "step") {
          row.costUsd += e.step.costUsd; row.inputTokens += e.step.inputTokens; row.outputTokens += e.step.outputTokens;
          if (!e.step.name.startsWith("tool:")) {
            row.modelCalls++; row.modelLatencyMs += e.step.latencyMs; row.cachedCalls += Number(e.step.cached);
          }
        }
      };
      try {
        const result = await runToResult(q.query, { forcePath, escalate: system !== "neuroroute-noesc" }, visit);
        Object.assign(row, scoreAnswer(result.answer, q.must_include), {
          answer: result.answer, pathTaken: result.pathTaken,
          confidence: result.confidence, needsReview: result.needsReview ?? false, reviewReason: result.reviewReason ?? null, wallClockMs: result.wallClockMs
        });
        streak = 0;
      } catch (err) { row.error = describeError(err).replace(/\s+/g, " ").trim().slice(0, 300); row.wallClockMs = Math.round(performance.now() - start); streak++; }
      const replacing = retries.has(system + "/" + id);
      if (replacing) row.retried = true;
      const clean = BenchRecord.parse(JSON.parse(safeJson(row)));
      if (replacing) {
        const previous = records.findIndex(r => r.system === system && r.id === id);
        records[previous] = clean;
        writeAtomic(file, records.map(r => JSON.stringify(r)).join("\n") + "\n");
      } else {
        appendFileSync(file, JSON.stringify(clean) + "\n");
        records.push(clean);
      }
      processed++;
      console.log(`[${records.length}/${total}] ${id} ${system} ${row.error ? "error" : row.correct ? "correct" : "wrong"} $${row.costUsd.toFixed(6)} ${(row.modelLatencyMs / 1000).toFixed(1)}s`);
      if (stop.signal.aborted || streak >= 5) break;
    }
  } finally { process.off("SIGINT", interrupt); }
  const summary = Summary.parse(summarize(records, meta));
  writeAtomic(join(folder, "summary.json"), safeJson(summary, true));
  writeAtomic(join(folder, "summary.md"), redactSecrets(markdown(summary)));
  console.log(folder, summary.headline);
  if (records.length < total || processed < pending.length) {
    console.log(`Resume: npm run bench -- ${mock ? "--mock" : "--yes"} --split ${split} --ids ${meta.queryIds.join(",")} --systems ${systems.join(",")} --delay-ms ${pause} --run-id ${runId} --resume${values["retry-errors"] ? " --retry-errors" : ""}${values.publish ? " --publish" : ""}`);
    process.exitCode = 1;
  } else if (values.publish) {
    if (records.filter(r => r.error !== null).length > 0.1 * records.length) throw new Error("Publication refused: more than 10% of records have errors.");
    mkdirSync("results/latest", { recursive: true });
    for (const name of ["results.jsonl", "summary.md", "summary.json"]) {
      const dest = join("results/latest", name);
      copyFileSync(join(folder, name), dest + ".tmp");
      renameSync(dest + ".tmp", dest);
    }
  }
}

main().catch(async err => {
  const { describeError } = await import("../src/core/errors");
  console.error(describeError(err));
  process.exitCode = 1;
});
