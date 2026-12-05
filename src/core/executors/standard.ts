import { standardPrompt } from "../prompts";
import type { Plan } from "../types";
import { executeCall, withContext, noteRetrieval } from "./fast";

export async function runStandard(query: string, plan: Plan) {
  const { prompt, retrieved } = withContext(query, 3, plan.retrieval);
  const result = await executeCall("medium", plan, standardPrompt, prompt);
  noteRetrieval(result, retrieved);
  return { ...result, retrieved };
}
