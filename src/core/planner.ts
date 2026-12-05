import { deepDifficulty, deepRisk, pathBudgets, standardDifficulty, standardRisk } from "./config";
import type { Estimate, PathName, Plan } from "./types";

export function pathPlan(path: PathName, tool: boolean, reason: string, retrieval = true): Plan {
  const useTool = path === "deep" && tool;
  return { path, retrieval, tool: useTool, verify: path === "deep", ...pathBudgets[path],
    maxSteps: useTool ? 4 : pathBudgets[path].maxSteps, reason };
}

export function plan(estimate: Estimate): Plan {
  if (estimate.risk >= deepRisk || estimate.difficulty >= deepDifficulty || (estimate.needsTool && estimate.difficulty >= 0.5)) {
    return pathPlan("deep", estimate.needsTool, "Risk or complexity calls for the deep path.", estimate.needsRetrieval);
  }
  if (estimate.difficulty >= standardDifficulty || estimate.risk >= standardRisk) {
    return pathPlan("standard", estimate.needsTool, "This question warrants a policy lookup.", estimate.needsRetrieval);
  }
  return pathPlan("fast", estimate.needsTool, "A short direct answer is sufficient.", estimate.needsRetrieval);
}
