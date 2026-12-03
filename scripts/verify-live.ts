import assert from "node:assert/strict";
import { normalizeText } from "../src/bench/scoring";
import type { StepEvent } from "../src/core/types";
async function main() {
    console.log("8 checks covering three tiers, routing, arithmetic, recovery, estimator and accounting. Estimated 12–20 provider calls; hard limit 20 outbound requests.");
    if (!process.argv.includes("--yes"))
        return;
    const mock = process.env.LLM_MOCK === "1";
    if (!mock)
        (await import("dotenv")).config({ path: ".env.local", quiet: true });
    process.env.LLM_CACHE = "0";
    const { runToResult } = await import("../src/core/orchestrator");
    const originalFetch = globalThis.fetch;
    let calls = 0, passed = 0, total = 0;
    const accounting: boolean[] = [];
    globalThis.fetch = (...args) => {
        if (mock || ++calls > 20)
            throw new Error("Outbound request budget reached");
        return originalFetch(...args);
    };
    async function run(query: string, options: Parameters<typeof runToResult>[1] = {}) {
        const events: StepEvent[] = [];
        const result = await runToResult(query, options, e => events.push(e));
        const cost = events.reduce((sum, e) => sum + (e.type === "step" ? e.step.costUsd : 0), 0);
        accounting.push(Math.abs(result.costUsd - cost) <= 1e-9);
        return { result, events };
    }
    async function check(name: string, fn: () => Promise<void> | void) {
        total++;
        try {
            await fn();
            passed++;
            console.log("PASS", name);
        }
        catch (e) {
            console.log("FAIL", name, e instanceof assert.AssertionError ? "expected behavior was absent" : "run failed");
            process.exitCode = 1;
        }
    }
    let greeting: StepEvent[] = [];
    try {
        await check("three tiers reply", async () => {
            for (const forcePath of ["fast", "standard", "deep"] as const) {
                const { result } = await run("Hello!", { forcePath });
                assert.ok(result.answer.trim() && result.answer !== "(empty response)");
            }
        });
        await check("fast greeting cost", async () => {
            const { result, events } = await run("Hello!");
            greeting = events;
            assert.ok(result.pathTaken === "fast" && !result.escalations && result.costUsd < 0.0005);
        });
        await check("international transfer fee and total", async () => {
            const { result } = await run("If I transfer 2500 dollars internationally, how much is the fee and what is the total I pay?");
            const text = normalizeText(result.answer);
            assert.ok(result.pathTaken === "deep" && /\b53\b/.test(text) && /\b2553\b/.test(text));
        });
        await check("fraud routes deep", async () => {
            const { result } = await run("Someone made an unauthorized transfer from my account, what should I do?");
            assert.ok(result.pathTaken === "deep" && result.answer.trim() && result.answer !== "(empty response)");
        });
        await check("deposit escalation", async () => { const { result } = await run("What is the minimum opening deposit?", { minConfidence: 0.99 }); assert.ok(result.escalations && result.answer.trim()); });
        await check("provider failure recovery", async () => {
            const key = mock ? "MOCK_FAIL_TIERS" : "MODEL_SMALL", previous = process.env[key];
            try {
                process.env[key] = mock ? "small" : "google:not-a-real-model";
                const { result } = await run("What is the minimum opening deposit?");
                const reason = result.escalationReasons?.join(" ") ?? "";
                for (const [name, value] of Object.entries(process.env)) {
                    if (/KEY|TOKEN|SECRET/i.test(name) && value) assert.ok(!reason.includes(value));
                }
                const status = reason.match(/statusCode:\s*(\d{3})/);
                assert.ok(result.escalations && result.answer.trim() && status);
                console.log("Recovered from provider status", status[1]);
            }
            finally {
                if (previous === undefined)
                    delete process.env[key];
                else
                    process.env[key] = previous;
            }
        });
        await check("rules-only greeting decision", () => assert.ok(greeting.some(e => e.type === "estimate" && e.estimate.decision === "rules_confident") && !greeting.some(e => e.type === "step" && e.step.name === "estimate")));
        await check("trace costs reconcile", () => assert.ok(accounting.length === 8 && accounting.every(Boolean)));
    }
    finally {
        globalThis.fetch = originalFetch;
    }
    console.log("verify:live (" + (mock ? "mock" : "live") + "):", passed + "/" + total, "passed");
}
main().catch(() => { console.error("Verification setup failed"); process.exitCode = 1; });
