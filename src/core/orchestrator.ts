import { describeError, PipelineError } from "./errors";
import { estimateQuery } from "./estimator";
import { runDeep } from "./executors/deep";
import { runFast } from "./executors/fast";
import { runStandard } from "./executors/standard";
import { pathPlan, plan } from "./planner";
import { logResult } from "./tracker";
import type { PathName, Result, StepEvent, StepRecord } from "./types";

type Options = { forcePath?: PathName };
const executors = { fast: runFast, standard: runStandard, deep: runDeep };

export async function* runQuery(query: string, opts: Options = {}): AsyncGenerator<StepEvent> {
  const start = performance.now();
  try {
    if (!query.trim()) throw new Error("Enter a question.");
    let selected;
    const trace: StepRecord[] = [];
    if (opts.forcePath) {
      selected = pathPlan(opts.forcePath, false, "The caller selected this path.");
    } else {
      const { estimate: assessment, step } = await estimateQuery(query);
      if (step) {
        trace.push(step);
        yield { type: "step", step };
      }
      yield { type: "estimate", estimate: assessment };
      selected = plan(assessment);
    }
    yield { type: "plan", plan: selected };
    const { answer, steps } = await executors[selected.path](query, selected);
    trace.push(...steps);
    for (const step of steps) yield { type: "step", step };
    let inputTokens = 0, outputTokens = 0, costUsd = 0;
    let latencyMs = 0;
    for (const step of trace) {
      // Cached steps retain the original model latency for comparable benchmarks.
      latencyMs += step.latencyMs;
      inputTokens += step.inputTokens;
      outputTokens += step.outputTokens;
      costUsd += step.costUsd;
    }
    yield { type: "final", result: {
      query, answer, pathTaken: selected.path, escalations: 0, confidence: null,
      latencyMs: Math.round(latencyMs), wallClockMs: Math.round(performance.now() - start),
      inputTokens, outputTokens, costUsd, trace,
    } };
  } catch (error) {
    // Provider errors can contain sensitive request details.
    const message = error instanceof Error && error.constructor === Error &&
      /^(Enter a question\.|Missing environment variable (MODEL|PRICE)_[A-Z_]+)$/.test(error.message)
      ? error.message : "Query execution failed. Check the selected model configuration and provider availability.";
    yield { type: "error", message, details: describeError(error) };
  }
}

export async function runToResult(query: string, opts?: Options, onEvent?: (event: StepEvent) => void): Promise<Result> {
  for await (const event of runQuery(query, opts)) {
    onEvent?.(event);
    if (event.type === "error") throw new PipelineError(event.message, event.details);
    if (event.type === "final") {
      await logResult(event.result);
      return event.result;
    }
  }
  throw new Error("Query ended without a result.");
}
