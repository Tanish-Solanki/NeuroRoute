import { createHash } from "node:crypto";
import { estimatorPrompt, verifierPrompt } from "./prompts";
import type { Tier } from "./config";

export const mockPrices = { small: [0.25, 1.50], medium: [0.30, 2.50], large: [0.50, 3.00] } as const;
const latencyRanges = { small: [300, 900], medium: [400, 1200], large: [1500, 6000] } as const;

export function mockReply(tier: Tier, prompt: string, system = "") {
  const [context, question] = prompt.split("\n\nCustomer question:");
  const query = (question ?? prompt).split("\n\nCalculator results:")[0].trim();
  if (process.env.MOCK_FAIL_TIERS?.split(",").some(t => t.trim() === tier) || query.includes("[mock:fail]")) {
    throw Object.assign(new Error("Simulated provider failure"), { statusCode: 503, isRetryable: true });
  }
  let text: string;
  if (system === estimatorPrompt) {
    const tool = /\d/.test(query) && /fee|total|calculate|interest|percent|%/i.test(query);
    text = JSON.stringify({
      difficulty: tool ? 0.7 : query.length > 60 ? 0.45 : 0.2,
      risk: /fraud|stolen|dispute|loan|unauthorized/i.test(query) ? 0.8 : 0.1, tool
    });
  } else if (system === verifierPrompt) {
    const supported = !String(JSON.parse(prompt).draft).includes("[mock:unsupported]");
    text = JSON.stringify({ supported, complete: supported, score: supported ? 0.9 : 0.2 });
  } else {
    const passage = question ? context.replace(/^PayNest policy excerpts:\s*/, "").trim().split("\n\n")[0] : "";
    const sentence = passage.split("\n").slice(1).join(" ").split(/(?<=[.!?])\s+/)[0];
    if (/^(hi|hello|hey|thanks|thank you)[!.\s]*$/i.test(query)) text = "Hello! How can I help?";
    else if (!sentence || query.includes("[mock:abstain]")) text = "I don't have that information.";
    else if (system.includes("wait for results") && /\d/.test(query) && /fee|total|percent|%/i.test(query)) {
      const amount = query.match(/\d[\d,.]*/)?.[0].replaceAll(",", "") ?? "0";
      text = `CALC: ${amount}*2%+3\nCALC: ${amount}+(${amount}*2%+3)`;
    } else if (/minimum opening deposit/i.test(query) && /no minimum opening deposit/i.test(context)) {
      text = "You can open the account without putting any money in upfront.";
    } else text = sentence;
    if (query.includes("[mock:lowconf]")) text += " [mock:unsupported] 938472";
    const calculation = prompt.split("\n\nCalculator results:")[1];
    if (calculation) {
      const fee = calculation.match(/^([\d.]+)\*2%\+3 = ([\d.]+)$/m);
      text = "FINAL: " + (fee ? `The fee is $${fee[2]} and the total is $${Number(fee[1]) + Number(fee[2])}.` : text);
    }
  }
  const [min, max] = latencyRanges[tier];
  const hash = createHash("sha256").update(prompt).digest().readUInt32BE();
  return {
    text, inputTokens: Math.ceil((system.length + prompt.length) / 4), outputTokens: Math.ceil(text.length / 4),
    latencyMs: min + hash % (max - min + 1)
  };
}

export function sampleMediaReply(data: string) {
  const hash = createHash("sha256").update(Buffer.from(data, "base64")).digest("hex");
  if (hash !== "0755758165a753936b24268c84075ff6baaa3ecb2b56ad86b2532511cd05f6ef") {
    throw new Error("Offline mode supports the sample receipt. Other attachments require a compatible provider.");
  }
  return JSON.stringify({ amountUsd: 2500, kind: "international" });
}
