import { config } from "dotenv";
import { callLLM } from "../src/core/llm";

if (process.env.LLM_MOCK !== "1") config({ path: ".env.local", quiet: true });

async function main() {
  for (const tier of ["small", "medium", "large"] as const) {
    try {
      const result = await callLLM({ tier, prompt: "Reply with the single word OK", cache: false });
      console.log(tier, JSON.stringify(result));
    } catch (error) {
      // Provider errors may include request details. Print only the error class.
      console.error(tier, "failed", error instanceof Error ? error.name : "unknown error");
      process.exitCode = 1;
    }
  }
}

void main();
