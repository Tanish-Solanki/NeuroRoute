import assert from "node:assert/strict";
import { createSseParser, formatSse } from "../src/lib/sse";
import { reduceEvent, startRun } from "../src/lib/runState";
import { computeConfidence, groundingScore } from "../src/core/confidence";
import { groundingReject, maxTotalModelCalls } from "../src/core/config";
import { runQuery } from "../src/core/orchestrator";
import type { Plan, StepEvent, StepRecord } from "../src/core/types";
import { describeError, isRetryableError } from "../src/core/errors";
import { estimateQuery, parseEstimateJson } from "../src/core/estimator";
import { modelCacheKey, normalizeUsage, thinkingOptions, type callLLM } from "../src/core/llm";
import { chitchatAccept } from "../src/core/config";
import { deepPrompt } from "../src/core/prompts";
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
  await testConfidence();
  await testEscalation();
  await testDashboardStream();
  await testLiveRunRegressions();
  await testBenchmark();
  console.log(`selftest: ${passed}/${total} passed`);
}

async function testConfidence() {
  const retrieved = [{ docId: "limits", title: "Limits", text: "You may send 5,000.", score: 0.4 }];
  await check("normalize currency", () => assert.equal(groundingScore("The limit is $5,000", retrieved).score, 1));
  await check("unsupported figure", () => assert.ok(groundingScore("Limit 72", retrieved).score < groundingReject));
  await check("ground computed figures", () => assert.equal(groundingScore("$50", retrieved, ["100 * 0.5 = 50"]).score, 1));
  await check("abstention", () => assert.deepEqual(groundingScore("I don't have that information", retrieved), { score: 0.2, abstained: true }));
  await check("empty grounding", () => assert.equal(groundingScore("(empty response)", retrieved).score, 0));
  for (const [path, answer, expected] of [
    ["fast", "Limit 5000", 0], ["fast", "I cannot answer", 0],
    ["standard", "5000 or 8000", 1], ["deep", "Limit 5000", 1],
  ] as const) await check(`verifier policy: ${path} / ${answer}`, async () => {
    let count = 0;
    const result = await computeConfidence({ path, answer, retrieved, query: "Limit?", deps: { call: async () => {
      count++;
      return { text: '```json\n{"supported":true,"complete":true,"score":0.8}\n```', model: "fake", cached: false,
        inputTokens: 3, outputTokens: 2, latencyMs: 7, costUsd: 0.01 };
    } } });
    assert.equal(count, expected);
    assert.equal(result.parts.verifier, expected ? 0.8 : null);
    if (result.abstained) assert.ok(result.score < 0.7);
  });
  for (const throws of [true, false]) await check(throws ? "verifier error" : "invalid verdict", async () => {
    const result = await computeConfidence({ path: "deep", query: "Limit?", answer: "Limit 5000", retrieved, deps: {
      call: async () => {
        if (throws) throw new Error("offline");
        return { text: "bad", model: "fake", inputTokens: 4, outputTokens: 1, latencyMs: 7, costUsd: 0.01, cached: true };
      },
    } });
    assert.equal(result.parts.verifier, null);
    assert.equal(result.score, 1);
    assert.ok(result.steps[0].note);
    if (!throws) assert.equal(result.steps[0].inputTokens, 4);
  });
}

async function simulate(options: NonNullable<Parameters<typeof runQuery>[1]> = {}, settings: {
  scores?: Partial<Record<PathName, number>>; fail?: PathName; empty?: PathName; deep?: boolean; exhaust?: boolean;
  mode?: "chitchat" | "no_evidence" | "normal"; abstained?: boolean;
} = {}) {
  let estimates = 0, checks = 0;
  const step = (path: PathName, name: string): StepRecord => ({ path, name, model: "fake", inputTokens: 3,
    outputTokens: 2, latencyMs: 10, costUsd: 1, cached: false });
  const execute = async (_query: string, selected: Plan) => {
    if (selected.path === settings.fail) throw new Error("fake provider failure");
    const length = settings.exhaust ? maxTotalModelCalls - 1 : 1;
    return { answer: settings.empty === selected.path ? "(empty response)" : selected.path + " answer",
      steps: Array.from({ length }, () => step(selected.path, "answer")) };
  };
  const events: StepEvent[] = [];
  for await (const event of runQuery("fixture", options, {
    estimateQuery: async () => {
      estimates++;
      return { estimate: { difficulty: settings.deep ? 0.9 : 0.1, risk: 0.1, needsTool: false, needsRetrieval: settings.mode !== "chitchat", reasons: [] },
        step: step("fast", "estimate") };
    },
    executors: { fast: execute, standard: execute, deep: execute },
    computeConfidence: async ({ path, needsRetrieval }) => {
      checks++;
      const mode = needsRetrieval === false ? "chitchat" : settings.mode === "no_evidence" ? "no_evidence" : "normal";
      return { score: settings.scores?.[path] ?? 0.9, parts: { mode, grounding: 1, retrieval: 1, verifier: 1 },
        abstained: settings.abstained ?? false, steps: [step(path, "verify")] };
    },
  })) events.push(event);
  const final = events.at(-1);
  return { events, estimates, checks, result: final?.type === "final" ? final.result : undefined };
}

async function testEscalation() {
  await check("fast accepted", async () => {
    const { result } = await simulate();
    assert.deepEqual(result?.pathsTried, ["fast"]);
    assert.equal(result?.escalations, 0);
  });
  await check("low fast confidence retries standard and counts all usage", async () => {
    const { result, events } = await simulate({}, { scores: { fast: 0.4 } });
    assert.deepEqual(result?.pathsTried, ["fast", "standard"]);
    assert.equal(result?.escalations, 1);
    assert.equal(result?.answer, "standard answer");
    assert.equal(result?.costUsd, 5);
    assert.equal(result?.latencyMs, 50);
    assert.equal(result?.inputTokens, 15);
    assert.equal(result?.outputTokens, 10);
    assert.deepEqual(events.map(e => e.type), ["step","estimate","plan","step","step","confidence","escalate","step","step","confidence","final"]);
  });
  await check("three low scores require review", async () => {
    const { result } = await simulate({}, { scores: { fast: 0, standard: 0, deep: 0 } });
    assert.deepEqual(result?.pathsTried, ["fast","standard","deep"]);
    assert.equal(result?.escalations, 2);
    assert.equal(result?.needsReview, true);
    assert.equal(result?.confidence, 0);
    assert.match(result.reviewReason ?? "", /below.*threshold/);
  });
  await check("deep has no next path", async () => {
    const { result } = await simulate({}, { deep: true, scores: { deep: 0.1 } });
    assert.deepEqual(result?.pathsTried, ["deep"]);
    assert.equal(result?.needsReview, true);
  });
  await check("executor failure escalates", async () => {
    const { events, result } = await simulate({}, { fail: "fast" });
    const escalation = events.find(e => e.type === "escalate");
    assert.match(escalation?.reason ?? "", /fake provider failure/);
    assert.equal(result?.answer, "standard answer");
  });
  await check("terminal executor error", async () => {
    const { events, result } = await simulate({}, { deep: true, fail: "deep" });
    assert.equal(result, undefined);
    assert.equal(events.at(-1)?.type, "error");
  });
  await check("escalation disabled", async () => {
    const { result } = await simulate({ escalate: false }, { scores: { fast: 0.2 } });
    assert.deepEqual(result?.pathsTried, ["fast"]);
    assert.equal(result?.needsReview, true);
  });
  await check("pure fixed baseline", async () => {
    const { result, estimates, checks } = await simulate({ forcePath: "deep" });
    assert.deepEqual(result?.pathsTried, ["deep"]);
    assert.equal(estimates, 0);
    assert.equal(checks, 0);
    assert.equal(result?.confidence, null);
    assert.equal(result?.costUsd, 1);
  });
  await check("fixed path optional confidence", async () => {
    const { result, checks } = await simulate({ forcePath: "fast", withConfidence: true }, { scores: { fast: 0 } });
    assert.equal(checks, 1);
    assert.equal(result?.escalations, 0);
  });
  await check("empty answer overrides a high score", async () => {
    const { events, result } = await simulate({}, { empty: "fast" });
    assert.equal(events.find(e => e.type === "confidence")?.score, 0);
    assert.equal(result?.pathTaken, "standard");
  });
  await check("model call budget stops further verification and escalation", async () => {
    const { result, checks } = await simulate({}, { exhaust: true });
    assert.equal(checks, 0);
    assert.equal(result?.trace.length, maxTotalModelCalls);
    assert.equal(result?.needsReview, true);
    assert.equal(result?.escalations, 0);
  });
}

async function testDashboardStream() {
  const frame = 'data: {"type":"done"}\n\n';
  const done = { type: "done" };
  await check("one SSE event", () => assert.deepEqual(createSseParser().push(frame), [done]));
  await check("split SSE event", () => {
    const parser = createSseParser();
    assert.deepEqual(parser.push(frame.slice(0, 12)), []);
    assert.deepEqual(parser.push(frame.slice(12)), [done]);
  });
  await check("two SSE events in one chunk", () => assert.deepEqual(createSseParser().push(frame + frame), [done, done]));
  await check("split CRLF delimiter", () => {
    const parser = createSseParser();
    assert.deepEqual(parser.push(frame.replaceAll("\n", "\r\n").slice(0, -1)), []);
    assert.deepEqual(parser.push("\n"), [done]);
  });
  await check("trailing partial frame", () => {
    const parser = createSseParser();
    assert.deepEqual(parser.push(frame + "da"), [done]);
    assert.deepEqual(parser.push(frame.slice(2)), [done]);
  });
  await check("skip malformed frames and comments", () => assert.deepEqual(createSseParser().push("data: {\n\n: ping\n\n" + frame), [done]));
  await check("formatter and parser round trip", () => {
    const e = { type: "error", message: "Two lines\nand a quote \"." } as const;
    assert.deepEqual(createSseParser().push(formatSse(e)), [e]);
  });
  const start = startRun("fixture", "adaptive", 0);
  await check("easy run reducer", async () => {
    const { events, result } = await simulate();
    const s = events.filter(e => e.type !== "step" || e.step.name !== "estimate").reduce(reduceEvent, start);
    assert.equal(s.status, "done");
    assert.deepEqual(s.attempts.map(a => [a.path, a.state]), [["fast", "done"]]);
    assert.equal(s.escalations.length, 0);
    assert.equal(s.final?.answer, result?.answer);
    assert.deepEqual(s.totals, { costUsd: 2, modelLatencyMs: 20, inputTokens: 6, outputTokens: 4, calls: 2 });
  });
  await check("escalation reducer preserves spent calls", async () => {
    const { events, result } = await simulate({}, { scores: { fast: 0.4 } });
    const s = events.reduce(reduceEvent, start);
    assert.deepEqual(s.attempts.map(a => [a.path, a.state]), [["router","done"],["fast","abandoned"],["standard","done"]]);
    assert.equal(s.escalations.length, 1);
    assert.equal(s.totals.costUsd, result?.costUsd);
    assert.equal(s.totals.calls, 5);
  });
  await check("reducer surfaces stream errors", () => {
    const s = reduceEvent(start, { type: "error", message: "Failed", details: "Example" });
    assert.equal(s.status, "error");
    assert.equal(s.details, "Example");
  });
  await check("failed attempt and local tool accounting", async () => {
    const { events } = await simulate({}, { fail: "fast" });
    const s = events.reduce(reduceEvent, start);
    assert.equal(s.attempts.find(a => a.path === "fast")?.state, "failed");
    const step: StepRecord = { name: "tool:calculator", path: "deep", model: "local",
      inputTokens: 0, outputTokens: 0, costUsd: 0, cached: false, latencyMs: 0.35 };
    const local = reduceEvent(start, { type: "step", step });
    assert.equal(local.totals.calls, 0);
    assert.equal(local.attempts[0].steps[0], step);
  });
  await check("unknown stream event ignored", () => {
    const [event] = createSseParser().push('data: {"type":"future"}\n\n');
    assert.equal(reduceEvent(start, event), start);
  });
}

async function testLiveRunRegressions() {
  const details = { textTokens: 12, reasoningTokens: 48 };
  for (const outputTokens of [60, undefined]) {
    await check("count reasoning once, total " + outputTokens, () => {
      assert.deepEqual(normalizeUsage({ inputTokens: 9, outputTokens, outputTokenDetails: details }), { inputTokens: 9, outputTokens: 60 });
    });
  }
  const model = "gemini-3-flash-preview";
  for (const [provider, id, thinking] of [
    ["google", model, "default"], ["google", model, "unknown"], ["openai", model, "low"],
    ["anthropic", model, "high"], ["google", "gemini-3-pro-preview", "minimal"], ["google", "gemini-2.0-flash", "low"],
  ]) await check("omit thinking " + [provider,id,thinking].join(" "), async () => assert.equal(await thinkingOptions(provider,id,thinking), undefined));
  await check("supported Google thinking level", async () => assert.deepEqual(await thinkingOptions("google",model,"minimal"),
    { google: { thinkingConfig: { thinkingLevel: "minimal" } } }));
  await check("thinking changes cache key", () => assert.notEqual(modelCacheKey(model,{prompt:"hello"},"low"), modelCacheKey(model,{prompt:"hello"},"high")));
  await check("deep planner requests calculated total", () => assert.match(deepPrompt, /every arithmetic step, including the final total[^\n]+CALC:/));

  for (const [needsRetrieval, answer, retrieval, mode, score, review] of [
    [false,"Hello! How can I help?",0,"chitchat",chitchatAccept,false],
    [false,"(empty response)",0,"normal",0,false],
    [true,"I don't have that information.",0,"no_evidence",0.75,false],
    [true,"The limit is $800.",0,"no_evidence",0,true],
    [true,"The limit is $800.",0.62,"normal",0.3,false],
  ] as const) await check("confidence " + mode + ": " + answer, async () => {
    let calls = 0;
    const result = await computeConfidence({ path: "fast", needsRetrieval, query: "Limit?", answer,
      retrieved: [{ docId: "limits", title: "Limits", text: "Domestic transfers", score: retrieval }],
      deps: { call: async () => { calls++; throw new Error("unexpected verifier"); } } });
    assert.equal(calls,0);
    assert.equal(result.parts.mode, mode);
    assert.equal(result.score,score);
    assert.equal(result.needsReview ?? false,review);
  });
  await check("ground figures from the query only", () => assert.equal(groundingScore("2500 plus 53", [], [], "Send $2,500").score, 0.5));
  for (const minConfidence of [0.7, 0.99]) await check("accept chit-chat at threshold " + minConfidence, async () => {
    const { result } = await simulate({ minConfidence }, { mode: "chitchat", scores: { fast: 0.39 } });
    assert.deepEqual(result?.pathsTried, ["fast"]);
    assert.equal(result?.needsReview, false);
  });
  for (const abstained of [true, false]) await check("no evidence with abstention " + abstained, async () => {
    const { result } = await simulate({ minConfidence: 0.99 }, { mode: "no_evidence", scores: { fast: abstained ? 0.75 : 0.4 }, abstained });
    assert.deepEqual(result?.pathsTried, ["fast"]);
    assert.equal(result?.needsReview, !abstained);
    assert.equal(result?.reviewReason, abstained ? undefined : "No matching knowledge found; a larger model cannot add facts.");
  });
  await check("demo threshold escalates normal lookup", async () => {
    const { result } = await simulate({ minConfidence: 0.99 }, { scores: { fast: 0.9, standard: 1 } });
    assert.deepEqual(result?.pathsTried, ["fast","standard"]);
  });
}

async function testBenchmark() {
  const { callLLM } = await import("../src/core/llm");
  const { scoreAnswer } = await import("../src/bench/scoring");
  const { wilson95, percentile } = await import("../src/bench/stats");
  const { summarize, pendingPairs } = await import("../src/bench/summarize");
  const { Summary } = await import("../src/bench/schema");
  const { existsSync, readdirSync } = await import("node:fs");
  const countCache = () => existsSync("cache") ? readdirSync("cache", { recursive: true }).length : 0;
  const fetch = globalThis.fetch;
  const keys = ["LLM_MOCK", "MOCK_FAIL_TIERS", "MODEL_SMALL", "PRICE_SMALL_IN", "PRICE_SMALL_OUT", "GOOGLE_GENERATIVE_AI_API_KEY"];
  const previous = keys.map(k => process.env[k]);
  try {
    globalThis.fetch = async () => { throw new Error("Unexpected network request"); };
    for (const key of keys) delete process.env[key];
    process.env.LLM_MOCK = "1";
    const options = { tier: "small" as const, prompt: "PayNest policy excerpts:\nLimits\nDaily limit is $500.\n\nCustomer question:\nWhat is the limit?" };
    const cacheBefore = countCache();
    const first = await callLLM(options);
    await check("deterministic offline reply", async () => assert.deepEqual(await callLLM(options), first));
    await check("mock pricing", () => assert.equal(first.costUsd, (0.25 * first.inputTokens + 1.5 * first.outputTokens) / 1e6));
    await check("mock bypasses disk cache", () => assert.equal(countCache(), cacheBefore));
    await check("routing switches off actual policy retrieval for greetings", async () => {
      const {withContext} = await import("../src/core/executors/fast");
      for (const [question, expected] of [["Hello!", false], ["What is the minimum opening deposit?", true]] as const) {
        const {estimate} = await estimateQuery(question);
        const selected = plan(estimate);
        assert.equal(selected.retrieval, expected);
        const context = withContext(question, 2, selected.retrieval);
        assert.equal(context.retrieved.length > 0, expected);
        if (!expected) assert.equal(context.prompt, question);
      }
    });
    await check("mock fee synthesis uses the completed calculation", async () => {
      for await (const event of runQuery("If I transfer 2500 dollars internationally, how much is the fee and what is the total I pay?")) {
        if (event.type === "error") throw Error(event.message);
        if (event.type === "final") {
          assert.match(event.result.answer, /\b53\b/);
          assert.match(event.result.answer, /\b2553\b/);
          return;
        }
      }
      assert.fail("missing final result");
    });
    await check("mock deposit answer addresses the policy", async () => {
      const events = [];
      for await (const event of runQuery("What is the minimum opening deposit?")) events.push(event);
      const result = events.find(e => e.type === "final")?.result;
      assert.equal(result?.pathTaken, "fast");
      assert.match(result.answer, /without putting any money/);
    });
    await check("mock abstention marker", async () => assert.equal(scoreAnswer((await callLLM({ ...options, prompt: options.prompt + " [mock:abstain]" })).text, ["limit"]).abstained, true));
    await check("tier failure injection", async () => {
      process.env.MOCK_FAIL_TIERS = "small";
      await assert.rejects(callLLM(options), { statusCode: 503, isRetryable: true });
      assert.ok((await callLLM({ ...options, tier: "medium" })).text);
    });
    delete process.env.LLM_MOCK;
    await check("original cache key", () => assert.equal(modelCacheKey("google:model", { prompt: "hello" }, "default"), "56f8934cf8abe9d293b86965ed8dbf489d52caaceb544f6baada1e7527846a03"));
    await check("normalized numeric answer", () => assert.equal(scoreAnswer("$2,553.", ["2,553", "2553"]).correct, true));
    await check("partial coverage", () => assert.equal(scoreAnswer("a fee", ["fee", "limit"]).coverage, 0.5));
    await check("empty answer incorrect", () => assert.equal(scoreAnswer("(empty response)", ["response"]).coverage, 0));
    await check("Wilson interval", () => { const ci = wilson95(7, 10)!; assert.ok(Math.abs(ci[0] - 0.397) < 0.005 && Math.abs(ci[1] - 0.892) < 0.005); assert.equal(wilson95(0, 0), null); });
    await check("interpolated percentiles", () => { assert.equal(percentile([1, 2, 3, 4, 5], 50), 3); assert.equal(percentile([1, 2, 3, 4, 5], 90), 4.6); assert.equal(percentile([], 90), null); });
    const model = { model: "mock:model", priceIn: 1, priceOut: 2, thinking: "default" };
    const meta: import("../src/bench/schema").RunMeta = {
      version: 1, runId: "test", createdAt: "fixture", mock: true, split: "all", gitHash: "unknown",
      dirty: "unknown", models: { small: model, medium: model, large: model }, thresholds: { confidenceThresholds: { fast: 0.7, standard: 0.7, deep: 0.6 }, noEvidenceRetrieval: 0.1, maxEscalations: 2 },
      estimator: "hybrid", systems: ["large", "neuroroute"], queryCount: 2, queryIds: ["q01", "q02"]
    };
    const row: import("../src/bench/schema").BenchRecord = {
      runId: "test", system: "neuroroute", id: "q01", tier: "easy", split: "dev", computed: false,
      query: "a", gold: "b", answer: "b", correct: true, coverage: 1, abstained: false, costUsd: 1, inputTokens: 1, outputTokens: 1, modelLatencyMs: 100, wallClockMs: 1,
      modelCalls: 1, cachedCalls: 0, pathTaken: "fast", pathsTried: ["fast"], escalations: 0, confidence: 1, needsReview: false, reviewReason: null, estimatorDecision: "rules_only", error: null
    };
    const rows = [row, { ...row, id: "q02", tier: "hard" as const, error: "offline", modelLatencyMs: 200 },
      { ...row, system: "large" as const, correct: false, costUsd: 2 }, { ...row, id: "q02", system: "large" as const, tier: "hard" as const, costUsd: 2 }];
    process.env.GOOGLE_GENERATIVE_AI_API_KEY = "test-key-1234567890";
    const summary = summarize(rows, meta);
    await check("summary costs, errors, accuracy and tiers", () => {
      const group = summary.systems.find(s => s.system === "neuroroute")!;
      assert.equal(group.overall.accuracy, 0.5); assert.equal(group.overall.totalCostUsd, 2); assert.equal(group.overall.p90, 100);
      assert.equal(group.perTier.hard.errors, 1); assert.equal(group.perTier.moderate.n, 0);
    });
    await check("paired comparisons", () => assert.deepEqual(summary.comparisons, [{ baseline: "large", n: 2, costSavingsPct: 50, accuracyDeltaPoints: 0, onlyNeuroRouteCorrect: 1, onlyBaselineCorrect: 1 }]));
    await check("unpaired comparisons omitted", () => assert.equal(summarize(rows.slice(0, -1), meta).comparisons.length, 0));
    await check("summary schema", () => { assert.ok(Summary.safeParse(summary).success); assert.ok(!Summary.safeParse({ ...summary, meta: undefined }).success); });
    await check("summary hygiene", () => assert.ok(!JSON.stringify(summary).includes("test-key-1234567890")));
    const { resolveRunName } = await import("../src/bench/runDir");
    const { buildView } = await import("../src/bench/view");
    const { BenchRecord } = await import("../src/bench/schema");
    const { loadRun } = await import("../src/lib/benchLoader");
    for (const name of ["latest", "mock-check", "2026-12-03T11-24-23-623Z"]) {
      await check("safe run name " + name, () => assert.equal(resolveRunName(name), name));
    }
    for (const name of ["", "..", "a/b", "a\\b", "C:\\x", "/etc", "a b", "a".repeat(82)]) {
      await check("invalid run name " + name, () => assert.equal(resolveRunName(name), null));
    }
    await check("old and retried benchmark files parse", () => {
      for (const record of [row, { ...row, retried: true }]) assert.ok(BenchRecord.safeParse(record).success);
      assert.ok(!BenchRecord.safeParse({ ...row, correct: undefined }).success);
      for (const m of [meta, { ...meta, retriedRecords: 1 }]) assert.ok(Summary.safeParse({ ...summary, meta: m }).success);
    });
    await check("retry adds only previous errors to pending work", () => {
      const done = new Set(["large/q01", "large/q02"]);
      assert.deepEqual(pendingPairs(meta.queryIds, ["large"], done), []);
      assert.deepEqual(pendingPairs([...meta.queryIds,"q03"], ["large"], done, new Set(["large/q02"])),
        [{ id:"q02", system:"large" }, { id:"q03", system:"large" }]);
    });
    const viewRows = rows.map((r,i) => i === 3 ? { ...r, correct:false } : r);
    const view = buildView(summarize(viewRows, meta), viewRows);
    await check("results view groups, costs, errors and query outcomes", () => {
      const router = view.systems[1];
      assert.equal(router.accuracy, 0.5);
      assert.equal(router.totalCostUsd, 2);
      assert.equal(view.highlight?.system, "neuroroute");
      assert.equal(view.highlight?.costPerCorrectUsd, 2);
      assert.deepEqual(view.byTier.filter(t => t.system === "neuroroute").map(t => [t.accuracy,t.n]), [[1,1],[null,0],[0,1]]);
      assert.deepEqual(view.explorer.onlyOneRight, ["q01"]);
      assert.deepEqual(view.explorer.allWrong, ["q02"]);
      assert.deepEqual(view.explorer.withErrors, ["q02"]);
      assert.equal(view.comparisons[0].onlyNeuroRouteCorrect, 1);
      assert.equal(view.comparisons[0].onlyBaselineCorrect, 0);
      assert.equal(view.comparisons[0].costDeltaPct, -50);
      assert.match(view.comparisons[0].interpretation, /cost 50.0% less/);
      assert.match(view.comparisons[0].interpretation, /may be chance/);
      assert.ok(!JSON.stringify(view).includes("test-key-1234567890"));
    });
    await check("unpaired and expensive comparisons", () => {
      const unpaired = buildView(summary, rows.slice(0,-1));
      assert.ok(unpaired.header.flags.differentIdSets);
      assert.equal(unpaired.comparisons.length, 0);
      const expensive = buildView(summary, rows.map(r => r.system === "neuroroute" ? { ...r, costUsd:10 } : r));
      assert.match(expensive.comparisons[0].interpretation, /more/);
      assert.doesNotMatch(expensive.comparisons[0].interpretation, /better/);
    });
    await check("missing benchmark has a path-free reason", async () => {
      const missing = await loadRun("selftest-missing-run");
      assert.ok(!missing.ok);
      assert.equal(missing.reason, "not found");
    });
    if (existsSync("results/mock-check/summary.json")) {
      await check("load mock benchmark", async () => assert.ok((await loadRun("mock-check")).ok));
    } else console.log("Skipping mock loader fixture until bench:mock creates it.");
    await check("resume skips finished pairs", () => assert.deepEqual(pendingPairs(["q01", "q02"], ["small", "large"], new Set(["small/q01", "large/q02"])),
      [{ id: "q01", system: "large" }, { id: "q02", system: "small" }]));
  } finally {
    globalThis.fetch = fetch;
    keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
  }
}

void main();
