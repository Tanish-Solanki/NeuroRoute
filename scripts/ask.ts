import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { z } from "zod";
import { runToResult } from "../src/core/orchestrator";
import { PathName } from "../src/core/types";

config({ path: ".env.local", quiet: true });

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { path: { type: "string" }, sample: { type: "string" }, estimator: { type: "string" } },
  });
  const forcePath = PathName.optional().parse(values.path);
  if (values.estimator !== undefined) process.env.ESTIMATOR = z.enum(["rules", "llm"]).parse(values.estimator);
  const sample = values.sample !== undefined;
  const question = positionals.join(" ").trim();
  if (sample === Boolean(question)) throw new Error("Supply a question or --sample N.");
  let queries = [question];
  if (sample) {
    const size = z.coerce.number().int().positive().parse(values.sample);
    const lines = (await readFile("data/benchmark.jsonl", "utf8")).trim().split(/\r?\n/);
    queries = lines.slice(0, size).map(line => z.object({ query: z.string() }).parse(JSON.parse(line)).query);
  }

  let completed = 0, input = 0, output = 0, cost = 0;
  let modelMs = 0, wallClockMs = 0, cachedCalls = 0;
  const paths = { fast: 0, standard: 0, deep: 0 };
  for (const [i, query] of queries.entries()) {
    if (i > 0) await delay(2000);
    console.log("\nQuestion:", query);
    try {
      const result = await runToResult(query, { forcePath }, event => {
        if (event.type === "estimate") {
          const { source, difficulty, risk, needsRetrieval, needsTool, reasons } = event.estimate;
          console.log(`Estimator: ${source} | difficulty ${difficulty} | risk ${risk} | needsRetrieval ${needsRetrieval} | needsTool ${needsTool}`);
          console.log("Reasons:", reasons.join(" "));
        }
        if (event.type === "plan") {
          if (forcePath) console.log("Estimator skipped (forced path)");
          paths[event.plan.path]++;
          console.log("Path:", event.plan.path, "-", event.plan.reason);
        }
      });
      console.log("Answer:", result.answer);
      for (const step of result.trace) {
        console.log(`${step.name} | ${step.model} | tokens ${step.inputTokens} in / ${step.outputTokens} out | ${step.latencyMs} ms | $${step.costUsd.toFixed(8)} | cached ${step.cached}`);
      }
      const hits = result.trace.filter(step => step.cached).length;
      const cacheLabel = hits > 0 && hits === result.trace.length ? " (cached)" : "";
      console.log(`Model latency ${result.latencyMs} ms${cacheLabel} | tokens ${result.inputTokens} in / ${result.outputTokens} out | cost $${result.costUsd.toFixed(8)}`);
      completed++;
      input += result.inputTokens;
      output += result.outputTokens;
      modelMs += result.latencyMs;
      wallClockMs += result.wallClockMs;
      cachedCalls += hits;
      cost += result.costUsd;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Query failed.");
      process.exitCode = 1;
    }
  }
  if (sample) console.log(`Totals: ${completed}/${queries.length} succeeded | model latency ${modelMs} ms | query wall-clock ${wallClockMs} ms | ${cachedCalls} cached calls | ${input} input tokens | ${output} output tokens | $${cost.toFixed(8)}`);
  if (sample) console.log(`Paths: fast ${paths.fast} | standard ${paths.standard} | deep ${paths.deep}`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Unable to run queries.");
  process.exitCode = 1;
});
