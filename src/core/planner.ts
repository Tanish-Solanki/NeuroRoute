import { deepDifficulty, deepRisk, pathBudgets, standardDifficulty } from "./config";
import type { Estimate, PathName, Plan } from "./types";

export function pathPlan(path: PathName, tool: boolean, reason: string): Plan {
  return { path, retrieval: path !== "fast", tool, verify: path === "deep", ...pathBudgets[path], reason };
}

export function plan(estimate: Estimate): Plan {
  if (estimate.risk >= deepRisk || estimate.difficulty >= deepDifficulty) {
    return pathPlan("deep", estimate.needsTool, "Risk or complexity calls for the deep path.");
  }
  if (estimate.needsRetrieval || estimate.difficulty >= standardDifficulty) {
    return pathPlan("standard", estimate.needsTool, "This question warrants a policy lookup.");
  }
  return pathPlan("fast", estimate.needsTool, "A short direct answer is sufficient.");
}
