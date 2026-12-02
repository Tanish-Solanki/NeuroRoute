import type { Tier } from "../config";
import { callLLM } from "../llm";
import type { ExecResult, Plan } from "../types";

export async function executeCall(tier: Tier, plan: Plan, system: string, prompt: string): Promise<ExecResult> {
  if (plan.maxSteps < 1) throw new Error("Step budget exhausted");
  const { text, ...metrics } = await callLLM({ tier, system, prompt, maxTokens: plan.maxTokens });
  const answer = text.trim();
  return {
    answer: answer || "(empty response)",
    steps: [{
      name: "answer", path: plan.path, ...metrics,
      ...(answer ? {} : { note: "Model returned empty text." }),
    }],
  };
}

export function runFast(query: string, plan: Plan) {
  return executeCall("small", plan, "You are a PayNest support assistant. Answer briefly. Avoid guessing bank policies.", query);
}
