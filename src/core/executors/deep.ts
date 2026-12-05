import { getTierConfig, type Thinking } from "../config";
import { thinkingOptions } from "../llm";
import { deepPrompt } from "../prompts";
import { calculate, extractCalcRequests } from "../tools";
import type { Plan } from "../types";
import { executeCall, withContext, noteRetrieval } from "./fast";

export async function runDeep(query: string, plan: Plan) {
  const { prompt, retrieved } = withContext(query, 5, plan.retrieval);
  // Reserve the initial model call and the final synthesis before offering the tool.
  const capacity = plan.tool ? Math.max(0, plan.maxSteps - 2) : 0;
  const system = capacity ? `${deepPrompt} If arithmetic is needed, write each expression on its own CALC: <expression> line and wait for results. Request at most ${capacity} calculations.` : deepPrompt;
  let thinking: Thinking | undefined;
  if (capacity && process.env.LLM_MOCK !== "1") {
    const { modelId, provider } = getTierConfig("large");
    thinking = await thinkingOptions(provider, modelId, "minimal") ? "minimal" : "low";
  }
  const first = await executeCall("large", plan, system, prompt, thinking);
  noteRetrieval(first, retrieved);
  const steps = first.steps;
  let answer = first.answer;
  const toolOutputs: string[] = [];
  const requests = capacity ? extractCalcRequests(answer) : [];
  if (requests.length) {
    const notes: string[] = [];
    for (const expression of requests.slice(0, capacity)) {
      const start = performance.now();
      let note: string;
      try {
        note = `${expression} = ${calculate(expression)}`;
        toolOutputs.push(note);
      } catch (error) {
        note = `${expression}: ${error instanceof Error ? error.message : "Calculation failed"}`;
      }
      notes.push(note);
      steps.push({ name: "tool:calculator", path: "deep", model: "local", inputTokens: 0,
        outputTokens: 0, costUsd: 0, cached: false, latencyMs: Number((performance.now() - start).toFixed(2)), note });
    }
    if (requests.length > capacity) notes.push("Remaining calculations skipped: step budget exhausted.");
    const final = await executeCall("large", plan, deepPrompt,
      `${prompt}\n\nCalculator results:\n${notes.join("\n")}\nGive the answer on a FINAL: line.`);
    steps.push(...final.steps);
    answer = final.answer;
  }
  const finalLine = answer.split(/\r?\n/).at(-1)?.match(/^\s*FINAL:\s*(.+)$/);
  return { answer: finalLine?.[1].trim() || answer, steps, retrieved, toolOutputs };
}
