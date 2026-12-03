import { z } from "zod";
import { chitchatAccept, noEvidenceRetrieval, groundingAccept, groundingReject, getVerifierTier } from "./config";
import { describeError } from "./errors";
import { callLLM } from "./llm";
import { verifierPrompt } from "./prompts";
import type { ExecResult, PathName, StepEvent, StepRecord } from "./types";

const stopwords = new Set("a an the is are be was were to of or and but at by in on for from as that this its with it you your can do does".split(" "));
const words = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(word => !stopwords.has(word));
type Chunk = { text?: string };
type Dependencies = { call?: typeof callLLM };
const verdict = z.object({ supported: z.boolean(), complete: z.boolean(), score: z.number().min(0).max(1) });

export function extractNumbers(text: string) {
  return (text.match(/-?\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?%?/g) ?? [])
    .map(token => String(Number(token.replace(/[$,%]/g, ""))));
}

export function groundingScore(answer: string, chunks: Chunk[], toolOutputs: string[] = [], query = "") {
  if (!answer.trim() || answer.trim() === "(empty response)") return { score: 0, abstained: false };
  if (/\b(don['’]t have|do not have|not available|cannot (?:find|answer)|can['’]t (?:find|answer)|no information)\b/i.test(answer)) {
    return { score: 0.2, abstained: true };
  }
  const evidence = chunks.map(chunk => chunk.text ?? "").join("\n");
  const numbers = extractNumbers(answer);
  if (numbers.length) {
    const found = new Set(extractNumbers([query, evidence, ...toolOutputs].join("\n")));
    return { score: numbers.filter(n => found.has(n)).length / numbers.length, abstained: false };
  }
  const found = new Set(words(evidence));
  const tokens = words(answer);
  const overlap = tokens.filter(word => found.has(word)).length / (tokens.length || 1);
  return { score: Math.min(1, overlap / 0.6), abstained: false };
}

export function retrievalScore(retrieved: { score: number }[]) {
  return Math.max(0, Math.min(1, (retrieved[0]?.score ?? 0) / 0.35));
}

export async function verifyAnswer(query: string, answer: string, chunks: Chunk[], deps: Dependencies = {}, path: PathName = "deep") {
  let step: StepRecord = { name: "verify", path, model: "medium", inputTokens: 0, outputTokens: 0, costUsd: 0, latencyMs: 0, cached: false };
  const start = performance.now();
  try {
    const { text, ...metrics } = await (deps.call ?? callLLM)({
      tier: getVerifierTier(), temperature: 0, maxTokens: 400, system: verifierPrompt,
      prompt: JSON.stringify({ question: query, passages: chunks.map(c => c.text), draft: answer }),
    });
    step = { ...step, ...metrics };
    const json = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const result = verdict.parse(JSON.parse(json));
    return { result, step };
  } catch (error) {
    if (step.model === "medium") step.latencyMs = Math.round(performance.now() - start);
    step.note = "Verifier unavailable: " + describeError(error);
    return { result: null, step };
  }
}

export async function computeConfidence({ path, query, answer, retrieved = [], toolOutputs = [], deps, allowVerify = true, needsRetrieval = true }: {
  path: PathName; query: string; answer: string; retrieved?: ExecResult["retrieved"]; toolOutputs?: string[]; deps?: Dependencies; allowVerify?: boolean; needsRetrieval?: boolean;
}): Promise<Pick<Extract<StepEvent, { type: "confidence" }>, "score" | "parts" | "abstained"> & { steps: StepRecord[]; needsReview?: boolean }> {
  const empty = !answer.trim() || answer.trim() === "(empty response)";
  const steps: StepRecord[] = [];
  if (!needsRetrieval && !empty) {
    return { score: chitchatAccept, parts: { mode: "chitchat" as const, grounding: null, retrieval: null, verifier: null },
      abstained: false, needsReview: false, steps };
  }
  const { score: g, abstained } = groundingScore(answer, retrieved, toolOutputs, query);
  const r = retrievalScore(retrieved);
  if (needsRetrieval && r < noEvidenceRetrieval) {
    return { score: empty ? 0 : abstained ? 0.75 : Math.min(0.7 * g + 0.3 * r, 0.4),
      parts: { mode: "no_evidence" as const, grounding: g, retrieval: r, verifier: null }, abstained, needsReview: !abstained, steps };
  }
  let v: number | null = null;
  if (allowVerify && (needsRetrieval || !empty) && (path === "deep" || (!abstained && g >= groundingReject && g < groundingAccept))) {
    const evidence = [...retrieved, ...toolOutputs.map(text => ({ text }))];
    const { result, step } = await verifyAnswer(query, answer, evidence, deps, path);
    v = result?.score ?? null;
    steps.push(step);
  }
  const weighted = v === null ? 0.7 * g + 0.3 * r : 0.5 * g + 0.2 * r + 0.3 * v;
  return { score: empty ? 0 : Math.min(1, Math.max(0, weighted)), parts: { mode: "normal" as const, grounding: g, retrieval: r, verifier: v }, abstained, steps };
}
