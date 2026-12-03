import { z } from "zod";

export const systems = ["small", "medium", "large", "neuroroute", "neuroroute-noesc"] as const;
export const System = z.enum(systems);
export type System = z.infer<typeof System>;
export const names: Record<System, string> = {
  small: "Always small", medium: "Always medium", large: "Always large",
  neuroroute: "NeuroRoute", "neuroroute-noesc": "NeuroRoute (no escalation)"
};
export const tiers = ["easy", "moderate", "hard"] as const;
const tier = z.enum(tiers), path = z.enum(["fast", "standard", "deep"]);
const count = z.number().int().nonnegative(), positive = z.number().nonnegative(), fraction = positive.max(1);
export const Query = z.object({
  id: z.string(), query: z.string(), tier, split: z.enum(["dev", "test"]), computed: z.boolean(),
  gold: z.string(), must_include: z.array(z.string()).min(1)
});
export type Query = z.infer<typeof Query>;
export const BenchRecord = Query.omit({ must_include: true }).extend({
  retried: z.boolean().optional(), runId: z.string(), system: System, answer: z.string(), correct: z.boolean(), coverage: fraction, abstained: z.boolean(),
  costUsd: positive, inputTokens: count, outputTokens: count, modelLatencyMs: positive, wallClockMs: positive,
  modelCalls: count, cachedCalls: count, pathTaken: path.nullable(), pathsTried: z.array(path), escalations: count,
  confidence: fraction.nullable(), needsReview: z.boolean(), reviewReason: z.string().nullable(),
  estimatorDecision: z.enum(["rules_only", "rules_confident", "rules_fallback", "llm"]).nullable(), error: z.string().nullable(),
});
export type BenchRecord = z.infer<typeof BenchRecord>;
const model = z.object({ model: z.string(), priceIn: positive, priceOut: positive, thinking: z.string() });
export const RunMeta = z.object({
  retriedRecords: count.optional(), version: z.literal(1), runId: z.string(), createdAt: z.string(), mock: z.boolean(),
  split: z.enum(["dev", "test", "all"]), gitHash: z.string(), dirty: z.union([z.boolean(), z.literal("unknown")]),
  models: z.object({ small: model, medium: model, large: model }), thresholds: z.object({
    confidenceThresholds: z.object({ fast: fraction, standard: fraction, deep: fraction }), noEvidenceRetrieval: fraction, maxEscalations: count
  }),
  estimator: z.enum(["hybrid", "rules", "llm"]), systems: z.array(System), queryCount: count, queryIds: z.array(z.string())
});
export type RunMeta = z.infer<typeof RunMeta>;
const group = z.object({
  n: count, errors: count, accuracy: fraction.nullable(), wilson95: z.tuple([fraction, fraction]).nullable(),
  meanCoverage: fraction.nullable(), totalCostUsd: positive, avgCostUsd: positive.nullable(), costPerCorrectUsd: positive.nullable(),
  avgModelLatencyMs: positive.nullable(), p50: positive.nullable(), p90: positive.nullable(), avgModelCalls: positive.nullable(),
  escalationRate: fraction.nullable(), needsReviewRate: fraction.nullable(), abstainRate: fraction.nullable(),
  pathDistribution: z.object({ fast: count, standard: count, deep: count })
});
export const Summary = z.object({
  version: z.literal(1), meta: RunMeta, systems: z.array(z.object({
    system: System, overall: group,
    perTier: z.object({ easy: group, moderate: group, hard: group })
  })), comparisons: z.array(z.object({
    baseline: z.enum(["large", "medium"]), n: count, costSavingsPct: z.number().nullable(), accuracyDeltaPoints: z.number(),
    onlyNeuroRouteCorrect: count, onlyBaselineCorrect: count
  })), headline: z.string(), caveats: z.array(z.string()),
  failures: z.array(BenchRecord.pick({ id: true, gold: true, answer: true, pathsTried: true }))
});
export type Summary = z.infer<typeof Summary>;
