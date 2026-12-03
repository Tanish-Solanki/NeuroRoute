import { z } from "zod";

const probability = z.number().min(0).max(1);
const count = z.number().int().nonnegative();

export const PathName = z.enum(["fast", "standard", "deep"]);
export type PathName = z.infer<typeof PathName>;

export const Estimate = z.object({
  source: z.enum(["llm", "rules"]).optional(),
  decision: z.enum(["rules_confident", "llm", "rules_fallback", "rules_only"]).optional(),
  difficulty: probability,
  risk: probability,
  needsRetrieval: z.boolean(),
  needsTool: z.boolean(),
  reasons: z.array(z.string()),
});
export type Estimate = z.infer<typeof Estimate>;

export const Plan = z.object({
  path: PathName,
  retrieval: z.boolean(),
  tool: z.boolean(),
  verify: z.boolean(),
  maxTokens: z.number().int().positive(),
  maxSteps: z.number().int().positive(),
  reason: z.string(),
});
export type Plan = z.infer<typeof Plan>;

export const StepRecord = z.object({
  name: z.string(),
  path: PathName,
  model: z.string(),
  inputTokens: count,
  outputTokens: count,
  latencyMs: z.number().nonnegative(),
  costUsd: z.number().nonnegative(),
  cached: z.boolean(),
  note: z.string().optional(),
});
export type StepRecord = z.infer<typeof StepRecord>;

export const Result = z.object({
  query: z.string(),
  answer: z.string(),
  pathTaken: PathName,
  pathsTried: z.array(PathName).optional(),
  needsReview: z.boolean().optional(),
  reviewReason: z.string().optional(),
  escalationReasons: z.array(z.string()).optional(),
  escalations: count.max(2),
  confidence: probability.nullable(),
  latencyMs: z.number().nonnegative(),
  wallClockMs: z.number().nonnegative(),
  inputTokens: count,
  outputTokens: count,
  costUsd: z.number().nonnegative(),
  trace: z.array(StepRecord),
});
export type Result = z.infer<typeof Result>;

export const StepEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("estimate"), estimate: Estimate }),
  z.object({ type: z.literal("plan"), plan: Plan }),
  z.object({ type: z.literal("step"), step: StepRecord }),
  z.object({ type: z.literal("confidence"), path: PathName, score: probability, threshold: probability,
    parts: z.object({ grounding: probability.nullable(), retrieval: probability.nullable(), verifier: probability.nullable(),
      mode: z.enum(["normal", "chitchat", "no_evidence"]).optional() }), abstained: z.boolean() }),
  z.object({ type: z.literal("escalate"), from: PathName, to: PathName, reason: z.string() }),
  z.object({ type: z.literal("final"), result: Result }),
  z.object({ type: z.literal("error"), message: z.string(), details: z.string().optional() }),
]);
export type StepEvent = z.infer<typeof StepEvent>;

export type ExecResult = {
  answer: string;
  steps: StepRecord[];
  toolOutputs?: string[];
  retrieved?: { docId: string; title: string; score: number; text?: string }[];
};
