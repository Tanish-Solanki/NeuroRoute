import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { anthropic } from "@ai-sdk/anthropic";
import { google } from "@ai-sdk/google";
import { getGoogleLanguageModelEntry } from "@ai-sdk/google/internal";
import { openai } from "@ai-sdk/openai";
import { generateText } from "ai";
import { z } from "zod";
import { getThinking, getTierConfig, type Thinking, type Tier } from "./config";
import { isRetryableError } from "./errors";
import { callBudget } from "./call-budget";

const providers = { anthropic, google, openai };
const response = z.object({
  text: z.string(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  latencyMs: z.number().nonnegative(),
  costUsd: z.number().nonnegative(),
  model: z.string(),
  cached: z.boolean(),
});

type Options = {
  tier: Tier;
  system?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  cache?: boolean;
  thinking?: Thinking;
};

async function readCache(path: string) {
  try {
    const entry = response.safeParse(JSON.parse(await readFile(path, "utf8")));
    return entry.success ? entry.data : undefined;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export function thinkingOptions(provider: string, modelId: string, level: string) {
  if (provider !== "google" || !(level === "minimal" || level === "low" || level === "medium" || level === "high")) return;
  const efforts = getGoogleLanguageModelEntry(modelId).capabilities.language.reasoning.efforts;
  if (efforts?.some(effort => effort === level)) return { google: { thinkingConfig: { thinkingLevel: level } } };
}

export function modelCacheKey(model: string, { system, prompt, maxTokens, temperature }: Pick<Options, "system" | "prompt" | "maxTokens" | "temperature">, thinking: string) {
  return createHash("sha256").update(JSON.stringify({ model, system, prompt, maxTokens, temperature, thinking })).digest("hex");
}

export function normalizeUsage(usage: { inputTokens?: number; outputTokens?: number;
  outputTokenDetails?: { textTokens?: number; reasoningTokens?: number } }) {
  // SDK totals already include reasoning. Sum the disjoint details only when the total is absent.
  const details = usage.outputTokenDetails;
  return { inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? ((details?.textTokens ?? 0) + (details?.reasoningTokens ?? 0)) };
}

export async function callLLM({ tier, system, prompt, maxTokens, temperature, cache, thinking }: Options) {
  const { model, provider, modelId, priceIn, priceOut } = getTierConfig(tier);
  const enabled = process.env.LLM_CACHE !== "0" && cache !== false;
  const providerOptions = thinkingOptions(provider, modelId, thinking ?? getThinking(tier));
  const key = modelCacheKey(model, { system, prompt, maxTokens, temperature }, providerOptions?.google.thinkingConfig.thinkingLevel ?? "default");
  const path = `cache/${key}.json`;
  if (enabled) {
    const hit = await readCache(path);
    if (hit) {
      callBudget.getStore()?.reserve();
      const entry = { ...hit, cached: true };
      callBudget.getStore()?.complete(entry);
      return entry;
    }
  }

  const languageModel = providers[provider](modelId);
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS ?? 60_000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new Error("LLM_TIMEOUT_MS must be a positive 32-bit integer");
  }
  const start = performance.now();
  for (let attempt = 0; ; attempt++) {
    callBudget.getStore()?.reserve();
    let result;
    try {
      result = await generateText({
        model: languageModel, system, prompt, maxOutputTokens: maxTokens, temperature,
        providerOptions, maxRetries: 0,
        abortSignal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (attempt >= 2 || !isRetryableError(error)) throw error;
      await delay(attempt === 0 ? 1000 : 3000);
      continue;
    }
    const { inputTokens, outputTokens } = normalizeUsage(result.usage);
    const entry = {
      text: result.text, inputTokens, outputTokens, model, cached: false,
      latencyMs: Math.round(performance.now() - start),
      costUsd: (inputTokens * priceIn + outputTokens * priceOut) / 1_000_000,
    };
    callBudget.getStore()?.complete(entry);
    if (enabled) {
      await mkdir("cache", { recursive: true });
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(entry), "utf8");
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true });
      }
    }
    return entry;
  }
}
