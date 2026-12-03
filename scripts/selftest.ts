import assert from "node:assert/strict";
import { describeError, isRetryableError } from "../src/core/errors";
import { estimateQuery, parseEstimateJson } from "../src/core/estimator";
import type { callLLM } from "../src/core/llm";
import { plan } from "../src/core/planner";
import { retrieve } from "../src/core/retrieval";
import { calculate, extractCalcRequests } from "../src/core/tools";
import type { Estimate, PathName } from "../src/core/types";

let passed = 0, total = 0;
async function check(name: string, test: () => void | Promise<void>) {
  total++;
  try {
    await test();
    passed++;
    console.log("PASS", name);
  } catch (error) {
    console.error("FAIL", name, error);
    process.exitCode = 1;
  }
}

async function main() {
  for (const [expression, expected] of [
    ["2+3*4", 14], ["(10-4)/3", 2], ["1000*0.015", 15], ["2,500*2", 5000],
    ["-5+10", 5], ["200*15%", 30], ["-.5 * (2 + 2)", -2],
  ] as const) {
    await check(expression, () => assert.equal(calculate(expression), expected));
  }
  for (const expression of ["10/0", "2+abc", "1+", "(1+2", "", "1,23"]) {
    await check("reject " + JSON.stringify(expression), () => assert.throws(() => calculate(expression)));
  }
  await check("calculator requests", () => assert.deepEqual(
    extractCalcRequests("CALC: 1+2\r\nignore CALC: 3\n  CALC: 2*4\nFINAL: done"), ["1+2", "2*4"]));

  const base: Estimate = { difficulty: 0.1, risk: 0.1, needsRetrieval: true, needsTool: false, reasons: ["Lookup"] };
  const json = JSON.stringify(base);
  await check("plain JSON", () => assert.deepEqual(parseEstimateJson(json), base));
  await check("fenced JSON with prose", () => assert.deepEqual(parseEstimateJson("Here:\n```json\n" + json + "\n```\nDone."), base));
  for (const invalid of ["garbage", "{}", JSON.stringify({ ...base, difficulty: 1.1 })]) {
    await check("reject estimate " + invalid, () => assert.equal(parseEstimateJson(invalid), null));
  }
  const metrics = { model: "fake:small", cached: true, inputTokens: 23, outputTokens: 17, latencyMs: 123, costUsd: 0.0001 };
  const fake = (text: string): typeof callLLM => async () => ({ text, ...metrics });
  process.env.ESTIMATOR = "llm";
  await check("forced LLM estimator and trace", async () => {
    const { estimate, step } = await estimateQuery("Hello", { call: fake(json) });
    assert.equal(estimate.source, "llm");
    assert.deepEqual(step, { ...metrics, name: "estimate", path: "fast" });
  });
  for (const [name, call] of [
    ["provider failure", async () => { throw new Error("offline fixture"); }],
    ["invalid JSON", fake("bad")], ["empty response", fake("")],
  ] as const) {
    await check("fallback on " + name, async () => {
      const { estimate, step } = await estimateQuery("Hello", { call });
      assert.equal(estimate.source, "rules");
      assert.equal(step, null);
      assert.match(estimate.reasons.join(" "), /fallback/i);
    });
  }
  await check("risk floor", async () => {
    const { estimate } = await estimateQuery("Someone made an unauthorized transfer from my account", { call: fake(json) });
    assert.equal(estimate.source, "llm");
    assert.ok(estimate.risk >= 0.6);
  });
  process.env.ESTIMATOR = "rules";
  await check("rules bypass the model", async () => {
    let calls = 0;
    const result = await estimateQuery("Hello", { call: async () => { calls++; throw new Error("unexpected call"); } });
    assert.equal(calls, 0);
    assert.equal(result.estimate.source, "rules");
    assert.equal(result.estimate.decision, "rules_only");
    assert.equal(result.step, null);
  });

  delete process.env.ESTIMATOR;
  for (const [query, path, risk, tool] of [
    ["Hello!", "fast", 0, false],
    ["Someone made an unauthorized transfer from my account", "deep", 0.8, false],
    ["If I transfer 2500 dollars internationally, how much is the fee?", "deep", 0.3, true],
    ["What is the minimum opening deposit?", "fast", 0.1, false],
  ] as const) {
    await check("hybrid bypass: " + query, async () => {
      let calls = 0;
      const { estimate, step } = await estimateQuery(query, { call: async () => { calls++; throw new Error("unexpected"); } });
      assert.equal(estimate.decision, "rules_confident");
      assert.equal(estimate.risk, risk);
      assert.equal(estimate.needsTool, tool);
      assert.equal(plan(estimate).path, path);
      assert.equal(calls, 0);
      assert.equal(step, null);
    });
  }
  const ambiguous = "I moved to a new city and changed my phone, what happens with my account and how do I update my details?";
  const compact = '{"difficulty":0.4,"risk":0.35,"tool":false}';
  await check("compact JSON score", () => assert.deepEqual(parseEstimateJson(compact), {
    difficulty: 0.4, risk: 0.35, needsTool: false, needsRetrieval: true,
    reasons: ["LLM scored difficulty 0.4 and risk 0.35."],
  }));
  await check("reject invalid compact risk", () => assert.equal(parseEstimateJson(compact.replace("0.35", "1.1")), null));
  await check("hybrid calls once for ambiguous query", async () => {
    let calls = 0;
    const { estimate, step } = await estimateQuery(ambiguous, { call: async options => {
      calls++;
      assert.equal(options.maxTokens, 300);
      return fake(compact)(options);
    } });
    assert.equal(calls, 1);
    assert.equal(estimate.decision, "llm");
    assert.equal(step?.name, "estimate");
  });
  await check("hybrid fallback", async () => {
    const { estimate, step } = await estimateQuery(ambiguous, { call: async () => { throw new Error("timeout"); } });
    assert.equal(estimate.decision, "rules_fallback");
    assert.equal(step, null);
    assert.match(estimate.reasons.join(" "), /fallback/);
  });
  for (const [name, error, retry] of [
    ["503", { statusCode: 503 }, true], ["429", { statusCode: 429 }, true],
    ["timeout", new Error("Request timed out"), true], ["network", new Error("fetch failed"), true],
    ["404", { statusCode: 404 }, false], ["400", { statusCode: 400, isRetryable: true }, false],
  ] as const) await check("retry " + name, () => assert.equal(isRetryableError(error), retry));
  await check("redact secrets in diagnostics", () => {
    const original = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    const secret = "test-key-1234567890";
    try {
      process.env.GOOGLE_GENERATIVE_AI_API_KEY = secret;
      const details = describeError(new Error("Invalid key " + secret));
      assert.ok(!details.includes(secret) && details.includes("[redacted]"));
    } finally {
      if (original === undefined) delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      else process.env.GOOGLE_GENERATIVE_AI_API_KEY = original;
    }
  });
  await check("describe non-Error throw", () => assert.match(describeError("offline"), /message: offline/));

  const cases: [number, number, boolean, PathName][] = [
    [0.1, 0.1, false, "fast"], [0.4, 0.1, false, "standard"], [0.1, 0.35, false, "standard"],
    [0.2, 0.7, false, "deep"], [0.8, 0.2, false, "deep"], [0.5, 0.1, true, "deep"],
  ];
  for (const [difficulty, risk, needsTool, path] of cases) {
    await check(`route difficulty ${difficulty}, risk ${risk}, tool ${needsTool}`, () => {
      const selected = plan({ ...base, difficulty, risk, needsTool });
      assert.equal(selected.path, path);
      assert.equal(selected.retrieval, true);
      assert.equal(selected.tool, needsTool && path === "deep");
      assert.equal(selected.maxSteps, needsTool ? 4 : { fast: 1, standard: 2, deep: 3 }[path]);
    });
  }
  await check("daily transfer limit retrieval", () => assert.equal(retrieve("daily transfer limit", 3)[0]?.docId, "daily-limits"));
  console.log(`selftest: ${passed}/${total} passed`);
}

void main();
