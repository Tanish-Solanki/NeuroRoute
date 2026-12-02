import { retrieve } from "../retrieval";
import type { Plan } from "../types";
import { executeCall } from "./fast";

export function withContext(query: string, k: number) {
  const chunks = retrieve(query, k);
  const context = chunks.map(chunk => chunk.title + "\n" + chunk.text).join("\n\n");
  return {
    prompt: `PayNest policy excerpts:\n${context}\n\nCustomer question:\n${query}`,
    retrieved: chunks.map(({ docId, title, score }) => ({ docId, title, score })),
  };
}

export async function runStandard(query: string, plan: Plan) {
  const { prompt, retrieved } = withContext(query, 3);
  const result = await executeCall("medium", plan,
    "Answer the PayNest question only from the supplied context. Say when it is insufficient.", prompt);
  return { ...result, retrieved };
}
