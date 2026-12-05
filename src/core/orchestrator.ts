import { readTransfer, type MediaInput } from "./media";
import { callBudget } from "./call-budget";
import { computeConfidence } from "./confidence";
import { confidenceThresholds, maxEscalations, maxTotalModelCalls } from "./config";
import { describeError, PipelineError } from "./errors";
import { estimateQuery } from "./estimator";
import { runDeep } from "./executors/deep";
import { runFast } from "./executors/fast";
import { runStandard } from "./executors/standard";
import { pathPlan, plan } from "./planner";
import { logResult } from "./tracker";
import type { ExecResult, PathName, Plan, Result, StepEvent, StepRecord } from "./types";

type Options = {
  media?: MediaInput;
  forcePath?: PathName; escalate?: boolean; minConfidence?: number; withConfidence?: boolean;
  onAttempt?: (path: PathName, answer: string) => void;
};
type Executor = (query: string, plan: Plan) => Promise<ExecResult>;
type Dependencies = {
  estimateQuery?: typeof estimateQuery; executors?: Partial<Record<PathName, Executor>>;
  computeConfidence?: typeof computeConfidence;
};
const executors = { fast: runFast, standard: runStandard, deep: runDeep };
const nextPath = { fast: "standard", standard: "deep", deep: null } as const;

export async function* runQuery(query: string, opts: Options = {}, deps: Dependencies = {}): AsyncGenerator<StepEvent> {
  const originalQuery = query;
  const start = performance.now();
  const trace: StepRecord[] = [];
  const pathsTried: PathName[] = [];
  const escalationReasons: string[] = [];
  let calls = 0;
  const reserve = () => {
    if (calls >= maxTotalModelCalls) throw new Error("Model call budget exhausted");
    calls++;
  };

  // Preserve completed model calls even if a later call fails or its JSON is unusable.
  async function attempt<T>(path: PathName, name: string, run: () => Promise<T>, stepsOf: (value: T) => StepRecord[]) {
    const completed: StepRecord[] = [];
    const before = calls;
    let steps: StepRecord[] = [];
    try {
      const value = await callBudget.run({ reserve, complete: ({ model, cached, latencyMs, costUsd, inputTokens, outputTokens }) => {
        completed.push({ path, name, model, cached, latencyMs, costUsd, inputTokens, outputTokens });
      } }, run);
      steps = stepsOf(value);
      return value;
    } catch (err) {
      if (calls === before && calls < maxTotalModelCalls) calls++;
      throw err;
    } finally {
      if (!steps.length) steps = completed;
      // Injected executors report calls through steps instead of the LLM wrapper.
      calls = Math.max(calls, before + steps.filter(s => !s.name.startsWith("tool:")).length);
      trace.push(...steps);
    }
  }

  try {
    if (!query.trim()) throw new Error("Enter a question.");
    if (opts.media) {
      const media = opts.media;
      const name = media.mediaType === "audio/wav" ? "audio extraction" : "receipt vision";
      try {
        const transfer = await attempt("deep", name, () => readTransfer(media), r => [{
          name, path: "deep", ...r.metrics, note: "USD " + r.amountUsd + " · " + r.kind + " transfer"
        }]);
        query = "For an " + transfer.kind + " transfer of " + transfer.amountUsd + " USD: " + query;
      } finally { for (const step of trace) yield { type: "step", step }; }
    }
    let selected: Plan;
    let needsTool = false, needsRetrieval = true;
    let reviewReason: string | undefined;
    if (opts.forcePath) selected = pathPlan(opts.forcePath, opts.forcePath === "deep", "The caller selected this path.");
    else {
      const estimateOffset = trace.length;
      const { estimate } = await attempt("fast", "estimate", () => (deps.estimateQuery ?? estimateQuery)(query),
        result => result.step ? [result.step] : []);
      for (const step of trace.slice(estimateOffset)) yield { type: "step", step };
      yield { type: "estimate", estimate };
      needsTool = estimate.needsTool;
      needsRetrieval = estimate.needsRetrieval;
      selected = plan(estimate);
    }
    yield { type: "plan", plan: selected };
    let answer = "", confidence: number | null = null, needsReview = false;
    for (;;) {
      const path = selected.path;
      pathsTried.push(path);
      const next = nextPath[path];
      const canEscalate = () => !opts.forcePath && opts.escalate !== false &&
        escalationReasons.length < maxEscalations && calls < maxTotalModelCalls;
      const offset = trace.length;
      let output: ExecResult;
      try {
        const execute = deps.executors?.[path] ?? executors[path];
        const budgetedPlan = calls + 1 === maxTotalModelCalls ? { ...selected, maxSteps: 1 } : selected;
        output = await attempt(path, "answer", () => execute(query, budgetedPlan), result => result.steps);
      } catch (err) {
        for (const step of trace.slice(offset)) yield { type: "step", step };
        if (!next || !canEscalate()) throw err;
        const details = describeError(err);
        const summary = details.split("\n").find(line => line.startsWith("message:")) ?? details;
        const status = details.match(/^statusCode: \d{3}$/m)?.[0];
        const reason = `Executor failed: ${summary.slice(0, 200)}${status ? " (" + status + ")" : ""}`;
        escalationReasons.push(reason);
        yield { type: "escalate", from: path, to: next, reason };
        selected = pathPlan(next, needsTool, reason, needsRetrieval);
        continue;
      }
      for (const step of trace.slice(offset)) yield { type: "step", step };
      answer = output.answer;
      opts.onAttempt?.(path, answer);
      if (opts.forcePath && !opts.withConfidence) break;
      const verifierOffset = trace.length;
      const assess = calls < maxTotalModelCalls ? deps.computeConfidence ?? computeConfidence : computeConfidence;
      const assessment = await attempt(path, "verify", () => assess({
        path, query, answer, needsRetrieval, retrieved: output.retrieved, toolOutputs: output.toolOutputs, allowVerify: calls < maxTotalModelCalls,
      }), value => value.steps);
      for (const step of trace.slice(verifierOffset)) yield { type: "step", step };
      confidence = !answer.trim() || answer.trim() === "(empty response)" ? 0 : assessment.score;
      const mode = assessment.parts.mode ?? "normal";
      const threshold = mode === "normal" && path !== "deep" ? opts.minConfidence ?? confidenceThresholds[path] : confidenceThresholds[path];
      yield { type: "confidence", path, score: confidence, threshold, parts: assessment.parts, abstained: assessment.abstained };
      if (mode === "chitchat") break;
      if (mode === "no_evidence") {
        needsReview = !assessment.abstained;
        if (needsReview) reviewReason = "No matching knowledge found; a larger model cannot add facts.";
        break;
      }
      if (confidence >= threshold) break;
      if (!next || !canEscalate()) {
        needsReview = true;
        reviewReason = `Confidence ${confidence.toFixed(2)} was below the ${threshold.toFixed(2)} threshold on the final attempt.`;
        break;
      }
      const reason = `Confidence ${confidence.toFixed(2)} is below ${threshold.toFixed(2)}.`;
      escalationReasons.push(reason);
      yield { type: "escalate", from: path, to: next, reason };
      selected = pathPlan(next, needsTool, reason, needsRetrieval);
    }
    const sum = (key: "costUsd" | "latencyMs" | "inputTokens" | "outputTokens") => trace.reduce((n, step) => n + step[key], 0);
    yield { type: "final", result: {
      query: originalQuery, answer, pathTaken: selected.path, pathsTried, escalationReasons, escalations: escalationReasons.length,
      confidence, needsReview, reviewReason, trace, costUsd: sum("costUsd"), inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"),
      latencyMs: Math.round(sum("latencyMs")), wallClockMs: Math.round(performance.now() - start),
    } };
  } catch (error) {
    yield { type: "error", message: "Query execution failed.", details: describeError(error) };
  }
}

type Listener = (event: StepEvent) => void;
export async function runToResult(query: string, opts?: Options, depsOrListener: Dependencies | Listener = {}, listener?: Listener): Promise<Result> {
  const deps = typeof depsOrListener === "function" ? {} : depsOrListener;
  const onEvent = typeof depsOrListener === "function" ? depsOrListener : listener;
  for await (const event of runQuery(query, opts, deps)) {
    onEvent?.(event);
    if (event.type === "error") throw new PipelineError(event.message, event.details);
    if (event.type === "final") {
      await logResult(event.result);
      return event.result;
    }
  }
  throw new Error("Query ended without a result.");
}
