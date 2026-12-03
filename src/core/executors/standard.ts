import { standardPrompt } from "../prompts";
import type { Plan } from "../types";
import { executeCall, withContext } from "./fast";

export async function runStandard(query: string, plan: Plan) {
  const { prompt, retrieved } = withContext(query, 3);
  const result = await executeCall("medium", plan, standardPrompt, prompt);
  return { ...result, retrieved };
}
