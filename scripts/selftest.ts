import assert from "node:assert/strict";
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
  delete process.env.ESTIMATOR;
  await check("default LLM estimator and trace", async () => {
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
    assert.equal(result.step, null);
  });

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
