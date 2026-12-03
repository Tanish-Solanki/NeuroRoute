import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { z } from "zod";
import { describeError, redactSecrets } from "../src/core/errors";
import { runToResult } from "../src/core/orchestrator";
import { PathName } from "../src/core/types";

if (process.env.LLM_MOCK !== "1") config({ path: ".env.local", quiet: true });

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { path: { type: "string" }, sample: { type: "string" }, estimator: { type: "string" },
      "no-escalate": { type: "boolean" }, "min-confidence": { type: "string" }, "with-confidence": { type: "boolean" } },
  });
  const forcePath = PathName.optional().parse(values.path);
  if (values.estimator !== undefined) process.env.ESTIMATOR = z.enum(["hybrid", "rules", "llm"]).parse(values.estimator);
  const minConfidence = z.coerce.number().min(0).max(1).optional().parse(values["min-confidence"]);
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
  const decisions = { rules_confident: 0, llm: 0, rules_fallback: 0, rules_only: 0 };
  let estimatorCost = 0, verifierCost = 0, escalationCount = 0, escalatedQueries = 0;
  let reviewed = 0, scored = 0, totalConfidence = 0;
  for (const [i, query] of queries.entries()) {
    if (i > 0) await delay(2000);
    console.log("\nQuestion:", redactSecrets(query));
    try {
      const result = await runToResult(query, {
        forcePath, minConfidence, escalate: !values["no-escalate"], withConfidence: values["with-confidence"],
        onAttempt: (path, answer) => console.log(`Attempt (${path}): ${redactSecrets(answer)}`),
      }, event => {
        if (event.type === "confidence") {
          const { grounding, retrieval, verifier } = event.parts;
          console.log(`Confidence ${event.score.toFixed(2)} | threshold ${event.threshold} | grounding ${grounding?.toFixed(2)} | retrieval ${retrieval?.toFixed(2)} | verifier ${verifier?.toFixed(2) ?? "none"} | abstained ${event.abstained}`);
        }
        if (event.type === "escalate") console.log(`Escalate ${event.from} -> ${event.to}: ${event.reason}`);
        if (event.type === "step") {
          cost += event.step.costUsd;
          if (event.step.name === "estimate") estimatorCost += event.step.costUsd;
          if (event.step.name === "verify") verifierCost += event.step.costUsd;
        }
        if (event.type === "estimate") {
          const { decision, difficulty, risk, needsTool, reasons } = event.estimate;
          if (decision) decisions[decision]++;
          console.log(`Estimator: ${decision} | difficulty ${difficulty} | risk ${risk} | needsTool ${needsTool} | ${reasons.join(" ")}`);
        }
        if (event.type === "plan") {
          if (forcePath) console.log("Estimator skipped (forced path)");
          paths[event.plan.path]++;
          console.log("Path:", event.plan.path, "-", event.plan.reason);
        }
      });
      console.log("Paths tried:", result.pathsTried?.join(" -> "), "| needsReview", result.needsReview);
      console.log("Final answer:", redactSecrets(result.answer));
      escalationCount += result.escalations;
      if (result.escalations) escalatedQueries++;
      if (result.needsReview) reviewed++;
      if (result.confidence !== null) { scored++; totalConfidence += result.confidence; }
      for (const step of result.trace) {
        const ms = step.latencyMs.toFixed(step.name.startsWith("tool:") ? 2 : 0);
        console.log(`${step.name} | ${step.model} | tokens ${step.inputTokens} in / ${step.outputTokens} out | ${ms} ms | $${step.costUsd.toFixed(8)} | cached ${step.cached}`);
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
    } catch (error) {
      console.error(`Failed query: ${redactSecrets(query)}\n${describeError(error)}`);
      process.exitCode = 1;
    }
  }
  if (sample) console.log(`Totals: ${completed}/${queries.length} succeeded | model latency ${modelMs} ms | query wall-clock ${wallClockMs} ms | ${cachedCalls} cached calls | ${input} input tokens | ${output} output tokens | $${cost.toFixed(8)}`);
  if (sample) {
    const share = cost > 0 ? estimatorCost / cost * 100 : 0;
    console.log(`Decisions: rules_confident ${decisions.rules_confident} | llm ${decisions.llm} | rules_fallback ${decisions.rules_fallback} | rules_only ${decisions.rules_only}`);
    console.log(`Estimator cost $${estimatorCost.toFixed(8)} (${share.toFixed(1)}% of traced spend)`);
    console.log(`Verifier cost $${verifierCost.toFixed(8)} (${(cost ? 100 * verifierCost / cost : 0).toFixed(1)}% of traced spend)`);
    console.log(`Escalations ${escalationCount} | ${(completed ? 100 * escalatedQueries / completed : 0).toFixed(1)}% of completed queries escalated | average confidence ${scored ? (totalConfidence / scored).toFixed(2) : "none"} | needsReview ${reviewed}`);
    console.log(`Paths: fast ${paths.fast} | standard ${paths.standard} | deep ${paths.deep}`);
  }
}

main().catch(error => {
  console.error(describeError(error));
  process.exitCode = 1;
});
