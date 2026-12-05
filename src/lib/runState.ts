import type { Estimate, PathName, Plan, Result, StepEvent, StepRecord } from "@/core/types";
import type { StreamEvent } from "./sse";

export type Mode = "adaptive" | PathName;
type Confidence = Extract<StepEvent, { type: "confidence" }>;
export type Attempt = {
  path: PathName | "router"; state: "running" | "done" | "failed" | "abandoned"; answer: string | null;
  confidence: Confidence | null; steps: StepRecord[];
};
export type RunState = {
  status: "idle" | "running" | "done" | "error"; query: string; mode: Mode; estimate: Estimate | null;
  plan: Plan | null; attempts: Attempt[]; escalations: Extract<StepEvent, { type: "escalate" }>[];
  final: Result | null; error: string | null; details: string | null; stopped: boolean;
  totals: { costUsd: number; inputTokens: number; outputTokens: number; modelLatencyMs: number; calls: number };
  startedAt: number | null; elapsedMs: number;
};

export function initialState(): RunState {
  return { status: "idle", query: "", mode: "adaptive", estimate: null, plan: null, attempts: [], escalations: [],
    final: null, error: null, details: null, stopped: false, startedAt: null, elapsedMs: 0,
    totals: { costUsd: 0, inputTokens: 0, outputTokens: 0, modelLatencyMs: 0, calls: 0 } };
}

export function startRun(query: string, mode: Mode, startedAt = Date.now()): RunState {
  return { ...initialState(), status: "running", query, mode, startedAt };
}

function update(attempts: Attempt[], path: Attempt["path"], patch: Partial<Attempt>) {
  const current = attempts.find(a => a.path === path);
  if (current) return attempts.map(a => a === current ? { ...a, ...patch } : a);
  const attempt: Attempt = { path, state: "running", answer: null, confidence: null, steps: [], ...patch };
  return [...attempts, attempt];
}

export function reduceEvent(state: RunState, event: StreamEvent): RunState {
  if (state.status !== "running") return state;
  const attempts = state.attempts;
  switch (event.type) {
    case "estimate": return { ...state, estimate: event.estimate };
    case "plan": return { ...state, plan: event.plan, attempts: update(attempts, event.plan.path, {}) };
    case "step": {
      const s = event.step;
      const running = attempts.find(a => a.path !== "router" && a.state === "running");
      const path = ["estimate", "receipt vision", "audio extraction"].includes(s.name) ? "router" : running?.path ?? s.path;
      const previous = attempts.find(a => a.path === path)?.steps ?? [];
      const t = state.totals;
      const modelCall = !s.name.startsWith("tool:");
      return { ...state, attempts: update(attempts, path, { steps: [...previous, s], state: path === "router" ? "done" : "running" }),
        totals: { costUsd: t.costUsd + s.costUsd, modelLatencyMs: t.modelLatencyMs + (modelCall ? s.latencyMs : 0),
          inputTokens: t.inputTokens + s.inputTokens, outputTokens: t.outputTokens + s.outputTokens,
          calls: t.calls + Number(modelCall) } };
    }
    case "confidence": return { ...state, attempts: update(attempts, event.path, { confidence: event, state: "done" }) };
    case "escalate": {
      const failed = !attempts.find(a => a.path === event.from)?.confidence;
      return { ...state, escalations: [...state.escalations, event],
        attempts: update(update(attempts, event.from, { state: failed ? "failed" : "abandoned" }), event.to, {}) };
    }
    case "final": return { ...state, status: "done", final: event.result,
      attempts: update(attempts, event.result.pathTaken, { state: "done", answer: event.result.answer }) };
    case "error": return { ...state, status: "error", error: event.message, details: event.details ?? null,
      attempts: attempts.map(a => a.state === "running" ? { ...a, state: "failed" } : a) };
    default: return state;
  }
}
