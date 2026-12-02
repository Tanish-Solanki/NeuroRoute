import type { Estimate } from "./types";

export function estimate(query: string): Estimate {
  const text = query.trim().toLowerCase();
  if (/^(hi|hello|hey|thanks|thank you|good (morning|evening))[!.\s]*$/.test(text)) {
    return { difficulty: 0, risk: 0, needsTool: false, needsRetrieval: false, reasons: ["Short greeting or thanks."] };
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
  return { difficulty: Math.min(1, difficulty), risk, needsTool, needsRetrieval, reasons };
}
