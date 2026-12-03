import { mockPrices } from "./mock";

export type Tier = "small" | "medium" | "large";
export type Thinking = "default" | "minimal" | "low" | "medium" | "high";

export function getThinking(tier: Tier): Thinking {
  const value = process.env[`THINKING_${tier.toUpperCase()}`] ?? (tier === "large" ? "low" : "default");
  if (value === "minimal" || value === "low" || value === "medium" || value === "high") return value;
  return "default";
}

export const deepDifficulty = 0.65;
export const deepRisk = 0.6;
export const standardDifficulty = 0.3;
export const standardRisk = 0.3;
export const simpleMaxWords = 9;
export const confidenceThresholds = { fast: 0.7, standard: 0.7, deep: 0.6 } as const;
export const maxEscalations = 2;
export const maxTotalModelCalls = 8;
export const groundingAccept = 0.85;
export const groundingReject = 0.4;
export const noEvidenceRetrieval = 0.1;
export const chitchatAccept = 0.9;
export function getVerifierTier(): Tier { return "medium"; }

export const pathBudgets = {
  fast: { maxTokens: 400, maxSteps: 1 },
  standard: { maxTokens: 800, maxSteps: 2 },
  deep: { maxTokens: 2500, maxSteps: 3 },
} as const;

function required(name: string, fallback?: string) {
  const value = process.env[name]?.trim() || fallback;
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

function price(name: string, fallback?: number) {
  const value = Number(required(name, fallback?.toString()));
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a nonnegative price in USD per million tokens`);
  }
  return value;
}

export function getTierConfig(tier: Tier) {
  const suffix = tier.toUpperCase();
  const name = `MODEL_${suffix}`;
  const mock = process.env.LLM_MOCK === "1";
  const prices = mock ? mockPrices[tier] : undefined;
  const model = required(name, mock ? "mock:" + tier : undefined);
  const match = /^([^:\s]+):([^\s]+)$/.exec(model);
  if (!match) throw new Error(`${name} must use provider:model-id format`);
  const [, provider, modelId] = match;
  if (provider !== "openai" && provider !== "google" && provider !== "anthropic" && !(mock && provider === "mock")) {
    throw new Error(`Unknown provider in ${name}. Expected openai, google or anthropic`);
  }
  return {
    model, provider, modelId,
    priceIn: price(`PRICE_${suffix}_IN`, prices?.[0]),
    priceOut: price(`PRICE_${suffix}_OUT`, prices?.[1]),
  } as const;
}
