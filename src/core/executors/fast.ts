import type { Thinking, Tier } from "../config";
import { callLLM } from "../llm";
import { fastPrompt } from "../prompts";
import { retrieve } from "../retrieval";
import type { ExecResult, Plan } from "../types";

export async function executeCall(tier: Tier, plan: Plan, system: string, prompt: string, thinking?: Thinking): Promise<ExecResult> {
  if (plan.maxSteps < 1) throw new Error("Step budget exhausted");
  const { text, ...metrics } = await callLLM({ tier, system, prompt, maxTokens: plan.maxTokens, thinking });
  const answer = text.trim();
  return {
    answer: answer || "(empty response)",
    steps: [{
      name: "answer", path: plan.path, ...metrics,
      ...(answer ? {} : { note: "Model returned empty text." }),
    }],
  };
}

export function withContext(query: string, k: number) {
  const chunks = retrieve(query, k);
  const context = chunks.map(chunk => chunk.title + "\n" + chunk.text).join("\n\n");
  return {
    prompt: `PayNest policy excerpts:\n${context}\n\nCustomer question:\n${query}`,
    retrieved: chunks,
  };
}

export async function runFast(query: string, plan: Plan) {
  const { prompt, retrieved } = withContext(query, 2);
  const result = await executeCall("small", plan, fastPrompt, prompt);
  return { ...result, retrieved };
}
