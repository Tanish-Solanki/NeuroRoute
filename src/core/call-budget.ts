import { AsyncLocalStorage } from "node:async_hooks";
import type { StepRecord } from "./types";

type Metrics = Omit<StepRecord, "path" | "name">;
type CallObserver = { reserve: () => void; complete: (metrics: Metrics) => void };

// Isolate accounting across concurrent queries, including provider retries and cache hits.
export const callBudget = new AsyncLocalStorage<CallObserver>();
