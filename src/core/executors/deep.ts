import type { Plan } from "../types";
import { executeCall } from "./fast";
import { withContext } from "./standard";

export async function runDeep(query: string, plan: Plan) {
  const { prompt, retrieved } = withContext(query, 5);
  const result = await executeCall("large", plan,
    "Use only the supplied PayNest policies. Briefly show the relevant policy steps or calculation. If evidence is insufficient, say so. Put the complete answer on the last line starting with FINAL:", prompt);
  const finalLine = result.answer.split(/\r?\n/).at(-1)?.match(/^\s*FINAL:\s*(.+)$/);
  return { ...result, answer: finalLine?.[1].trim() || result.answer, retrieved };
}
