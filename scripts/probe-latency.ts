import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { config } from "dotenv";
import { z } from "zod";
import { getTierConfig } from "../src/core/config";
import { describeError } from "../src/core/errors";
import { callLLM } from "../src/core/llm";
import { fastPrompt } from "../src/core/prompts";
import { retrieve } from "../src/core/retrieval";

if (process.env.LLM_MOCK !== "1") config({ path: ".env.local", quiet: true });

async function main() {
  const { values } = parseArgs({ options: {
    calls: { type: "string", default: "5" }, tier: { type: "string" }, model: { type: "string" },
  } });
  const calls = z.coerce.number().int().min(1).max(10).parse(values.calls);
  const tiers = ["small", "medium", "large"] as const;
  const tier = z.enum(tiers).optional().parse(values.tier);
  if (values.model !== undefined) {
    if (!tier) throw new Error("--model requires --tier");
    process.env[`MODEL_${tier.toUpperCase()}`] = values.model;
  }
  const selected = tier ? [tier] : tiers;
  const chunk = retrieve("daily transfer limit", 1)[0];
  const prompt = `PayNest policy excerpt:\n${chunk.text}\n\nWhat is the daily domestic transfer limit?`;
  const runs = selected.map(tier => ({ tier, model: getTierConfig(tier).model }));
  console.log(`Planned ${process.env.LLM_MOCK === "1" ? "mock" : "live"} calls: ${calls * runs.length} (transient failures may trigger retries).`);
  const rows = [];
  let started = false;
  for (const { tier, model } of runs) {
    const latencies: number[] = [];
    let input = 0, output = 0, cost = 0;
    for (let i = 0; i < calls; i++) {
      if (started) await delay(1500);
      started = true;
      try {
        const result = await callLLM({ tier, prompt, system: fastPrompt, maxTokens: 400, temperature: 0, cache: false });
        latencies.push(result.latencyMs);
        input += result.inputTokens;
        output += result.outputTokens;
        cost += result.costUsd;
      } catch (error) {
        console.error(`${tier} ${i + 1}/${calls}: ${describeError(error).replaceAll("\n", " | ")}`);
      }
    }
    latencies.sort((a, b) => a - b);
    const n = latencies.length;
    const median = (latencies[Math.floor((n - 1) / 2)] + latencies[Math.floor(n / 2)]) / 2;
    rows.push({ tier, model, "ok/total": `${n}/${calls}`, "median ms": n ? Math.round(median) : "-",
      "p90 ms": latencies[Math.ceil(n * 0.9) - 1] ?? "-", "max ms": latencies.at(-1) ?? "-",
      "avg tokens in": n ? (input / n).toFixed(1) : "-", "avg tokens out": n ? (output / n).toFixed(1) : "-",
      "avg USD": n ? (cost / n).toFixed(8) : "-" });
  }
  console.table(rows);
}

main().catch(error => {
  console.error(describeError(error));
  process.exitCode = 1;
});
