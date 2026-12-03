import { z } from "zod";
import { simpleMaxWords } from "./config";
import { callLLM } from "./llm";
import { estimatorPrompt } from "./prompts";
import { Estimate, type StepRecord } from "./types";

export function estimateRules(query: string): Estimate {
  const text = query.trim().toLowerCase();
  if (/^(hi|hello|hey|thanks|thank you|good (morning|evening))[!.\s]*$/.test(text)) {
    return { source: "rules", difficulty: 0, risk: 0, needsTool: false, needsRetrieval: false, reasons: ["Short greeting or thanks."] };
  }

  const reasons: string[] = [];
  let difficulty = 0.1;
  const risk = /\b(fraud|stolen|unauthori[sz]ed|disputes?|legal|loans?|large transfer|clos(?:e|ing) (?:my |an? |the )?(?:spending )?account)\b/.test(text) ? 0.8 : 0;
  if (risk) reasons.push("Concerns account security, lending or another sensitive action.");

  const policyTerms = /\b(limits?|polic(?:y|ies)|how long|eligib\w*|rates?|fees?|interest|hours|how (?:old|many|soon)|when|kyc|verif\w*|paynest|costs?|minimum|maximum|deposits?|replacements?)\b/;
  const bankTopics = /\b(accounts?|transfers?|cards?|purchases?|identity|payroll|support|savings|atm|loans?|disputes?)\b/;
  const needsRetrieval = policyTerms.test(text) || bankTopics.test(text);
  if (needsRetrieval) reasons.push("Asks about PayNest policy or terms.");

  const math = /\b(calculate|total|how much|percent(?:age)?|fees?|remaining|earn)\b/.test(text);
  const needsTool = math && (/\d/.test(text) || /\b(calculate|total|remaining)\b/.test(text));
  if (math) {
    difficulty += needsTool ? 0.6 : 0.1;
    reasons.push(needsTool ? "Requires a calculation." : "Mentions an amount or fee.");
  }
  if (text.split(/\s+/).length > 24) {
    difficulty += 0.2;
    reasons.push("Long question with additional details.");
  }
  if ((text.match(/\?/g) ?? []).length > 1 || /\b(and|then) (?:how|what|when|can|do|which)\b/.test(text)) {
    difficulty += 0.25;
    reasons.push("Contains multiple question parts.");
  }
  if (!reasons.length) reasons.push("Short general request.");
  return { source: "rules", difficulty: Math.min(1, difficulty), risk, needsTool, needsRetrieval, reasons };
}

export function classifyByRules(query: string): { estimate: Estimate; confident: boolean } {
  const estimate = estimateRules(query);
  const text = query.trim().toLowerCase();
  const math = /\b(calculate|total|how much|percent(?:age)?|fees?|costs?|interest|pay)\b|%/.test(text);
  const digits = /\d/.test(text);
  const needsTool = math && digits;
  if (estimate.difficulty === 0) {
    return { estimate: { ...estimate, difficulty: 0.05 }, confident: true };
  }
  if (estimate.risk >= 0.8) {
    return { estimate: { ...estimate, difficulty: 0.6, needsTool }, confident: true };
  }
  if (needsTool) {
    return { estimate: { ...estimate, difficulty: 0.7, risk: 0.3, needsTool, needsRetrieval: true,
      reasons: ["An amount and a math term indicate arithmetic."] }, confident: true };
  }
  const question = /^(who|what|where|when|why|how|which|can|is|are|do|does)\b/.test(text) || text.endsWith("?");
  const exclusions = /\b(cards?|freeze|passwords?|pins?|login|limit increase|account closure|and|also|or|compare|difference|versus|vs|but)\b/;
  if (question && text.split(/\s+/).length <= simpleMaxWords && (text.match(/\?/g) ?? []).length <= 1
    && !digits && !math && !exclusions.test(text)) {
    return { estimate: { ...estimate, difficulty: 0.2, risk: 0.1, needsRetrieval: true, needsTool: false,
      reasons: ["Short single-fact lookup."] }, confident: true };
  }
  return { estimate, confident: false };
}

const scores = Estimate.omit({ source: true, decision: true });
const compactScores = scores.pick({ difficulty: true, risk: true }).extend({ tool: z.boolean() }).strict();

export function parseEstimateJson(text: string): Estimate | null {
  // Ignore prose and fence markers outside the first object. Braces inside strings are data.
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0, quoted = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") { i++; continue; }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === "{") depth++;
    if (c === "}" && --depth === 0) {
      try {
        const object = JSON.parse(text.slice(start, i + 1));
        const compact = compactScores.safeParse(object);
        if (compact.success) {
          const { difficulty, risk, tool } = compact.data;
          return { difficulty, risk, needsRetrieval: true, needsTool: tool,
            reasons: [`LLM scored difficulty ${difficulty} and risk ${risk}.`] };
        }
        const estimate = scores.parse(object);
        if (!estimate.reasons.length) return null;
        return { ...estimate, reasons: estimate.reasons.slice(0, 3) };
      } catch {
        return null;
      }
    }
  }
  return null;
}

type Dependencies = { call?: typeof callLLM };
type Assessment = { estimate: Estimate; step: StepRecord | null };

export async function estimateLLM(query: string, deps: Dependencies = {}) {
  const { text, ...metrics } = await (deps.call ?? callLLM)({
    tier: "small", temperature: 0, maxTokens: 300, system: estimatorPrompt, prompt: query,
  });
  const parsed = parseEstimateJson(text);
  if (!parsed) throw new Error("Invalid estimator response");
  const estimate: Estimate = { ...parsed, source: "llm", decision: "llm" };
  const step: StepRecord = { name: "estimate", path: "fast", ...metrics };
  return { estimate, step };
}

export async function estimateQuery(query: string, deps?: Dependencies): Promise<Assessment> {
  const mode = process.env.ESTIMATOR ?? "hybrid";
  if (mode === "rules") return { estimate: { ...estimateRules(query), decision: "rules_only" }, step: null };
  if (mode !== "llm" && mode !== "hybrid") throw new Error("ESTIMATOR must be hybrid, llm or rules");
  const { estimate: rules, confident } = mode === "hybrid"
    ? classifyByRules(query)
    : { estimate: estimateRules(query), confident: false };
  if (confident) return { estimate: { ...rules, decision: "rules_confident" }, step: null };
  try {
    const { estimate, step } = await estimateLLM(query, deps);
    estimate.risk = Math.max(estimate.risk, rules.risk);
    const reasons = new Set(estimate.reasons.map(reason => reason.trim().toLowerCase()));
    for (const signal of rules.reasons) {
      if (!reasons.has(signal.toLowerCase())) estimate.reasons.push(signal);
    }
    return { estimate, step };
  } catch {
    rules.reasons.push("Estimator unavailable or invalid; used rule fallback.");
    return { estimate: { ...rules, decision: "rules_fallback" }, step: null };
  }
}
