import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createSseParser, type StreamEvent } from "../src/lib/sse";
import { initialState, reduceEvent } from "../src/lib/runState";
import { BenchRecord, Summary } from "../src/bench/schema";
import { callBudget } from "../src/core/call-budget";
import { callLLM } from "../src/core/llm";
process.env.LLM_MOCK = "1";
process.env.GOOGLE_GENERATIVE_AI_API_KEY = "test-key-1234567890";
delete process.env.MOCK_FAIL_TIERS;
const folder = "results/mock-qa";
mkdirSync(folder, { recursive: true });
const rows: {
    group: string;
    name: string;
    status: string;
    ms: number;
    reason: string;
}[] = [];
const notes: string[] = [];
let group = "Setup", blocked = "", base = "", completed = 0, longest = { events: 0, chunks: 0, ms: 0 };
const children = new Set<ChildProcess>();
let treeCleanupAvailable = true;
function killTree(pid: number) {
    return spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).status === 0;
}
function kill(child: ChildProcess) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
        if (process.platform === "win32") {
            if (!killTree(child.pid)) child.kill();
        }
        else {
            try {
                process.kill(-child.pid, "SIGKILL");
            }
            catch {
                child.kill("SIGKILL");
            }
        }
    }
    children.delete(child);
}
function cleanup() { for (const c of children)
    kill(c); }
process.on("exit", cleanup);
for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => { cleanup(); process.exit(1); });
function start(command: string, args: string[], env: Record<string, string> = {}, shell = false) {
    const child = spawn(command, args, { shell, detached: process.platform !== "win32", windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env, NODE_ENV: "test", LLM_MOCK: "1" } });
    children.add(child);
    let output = "";
    for (const stream of [child.stdout, child.stderr])
        stream.on("data", s => { output = (output + s).slice(-16000); });
    const done = new Promise<number>(res => {
        child.once("error", () => res(-1));
        child.once("close", code => { children.delete(child); res(code ?? -1); });
    });
    return { child, done, output: () => output };
}
function script(path: string, args: string[], env: Record<string, string> = {}) { return start(process.execPath, ["--import", "tsx", path, ...args], env); }
async function check(name: string, fn: () => unknown, skip = "") {
    const start = performance.now();
    let status = skip ? "SKIP" : "PASS", reason = skip;
    if (!skip)
        try {
            await fn();
        }
        catch (e) {
            status = "FAIL";
            reason = e instanceof Error ? e.message.split("\n")[0].slice(0, 140) : "operation failed";
            process.exitCode = 1;
        }
    rows.push({ group, name, status, ms: Math.round(performance.now() - start), reason });
    console.log(status, group, name, reason);
}
function expect(ok: unknown, reason: string): asserts ok { if (!ok)
    throw new Error(reason); }
function safe(text: string) {
    expect(!/\x41Iza|sk-|[DC]:\\|\/home\/|    at /.test(text), "response contained a restricted prefix, path or stack");
    for (const [k, v] of Object.entries(process.env))
        if (/KEY|TOKEN|SECRET/i.test(k) && v)
            expect(!text.includes(v), "response contained a protected environment value");
}
function lines(file: string) { return existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).length : 0; }
const mockLog = () => lines("logs/mock-requests.jsonl");
async function port() {
    const s = createServer();
    await new Promise<void>((ok, no) => { s.once("error", no); s.listen(0, "127.0.0.1", ok); });
    const p = s.address();
    await new Promise<void>((ok, no) => s.close(e => e ? no(e) : ok()));
    if (!p || typeof p === "string")
        throw Error("No local port");
    return p.port;
}
async function server(label: string, tests: () => Promise<void>) {
    group = label;
    base = "";
    blocked = "";
    let proc: ReturnType<typeof start> | undefined;
    try {
        try {
            if (!treeCleanupAvailable) throw Error("process-tree cleanup permission denied; server was not started");
            const p = await port();
            proc = start("node", ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(p)], {}, true);
            const url = "http://127.0.0.1:" + p, end = Date.now() + 60000;
            while (Date.now() < end) {
                if (proc.child.exitCode !== null)
                    throw Error(/EPERM|EACCES/.test(proc.output()) ? "local listen permission denied" : "next start exited");
                let r: Response | undefined;
                try {
                    r = await fetch(url, { signal: AbortSignal.timeout(2500) });
                }
                catch (e) {
                    const code = (e as {
                        cause?: NodeJS.ErrnoException;
                    }).cause?.code;
                    if (code === "EACCES" || code === "EPERM")
                        throw Error("local HTTP connection blocked: " + code);
                }
                if (r) {
                    const html = await r.text();
                    safe(JSON.stringify([...r.headers]) + html);
                    expect(r.ok, "readiness HTTP " + r.status);
                    expect(html.includes("MOCK MODE"), "mock server identity could not be confirmed");
                    base = url;
                    break;
                }
                await delay(200);
            }
            if (!base)
                throw Error("local HTTP readiness timeout (60 s)");
        }
        catch (e) {
            blocked = e instanceof Error ? e.message : "local server unavailable";
            notes.push(label + ": " + blocked);
            await check("production server readiness", () => { throw Error(blocked); }, /EACCES|EPERM|permission/i.test(blocked) ? blocked : "");
            if (label !== "Pages") group = label + " (direct handler)";
        }
        await tests();
    }
    finally {
        if (proc)
            kill(proc.child);
    }
}
let client = 0;
async function request(body: string, method = "POST", key = String(++client), signal?: AbortSignal) {
    const req = new Request((base || "http://localhost") + "/api/route", { method, body: method === "POST" ? body : undefined, headers: { "Content-Type": "application/json", "x-forwarded-for": key }, signal: signal ?? AbortSignal.timeout(15000) });
    const handler = base ? null : await import("../src/app/api/route/route");
    const res = handler ? (method === "GET" ? await handler.GET() : await handler.POST(req)) : await fetch(req);
    safe(JSON.stringify([...res.headers]));
    return res;
}
async function stream(query: string, options: Record<string, unknown> = {}, key?: string) {
    const res = await request(JSON.stringify({ query, ...options }), "POST", key);
    expect(res.status === 200 && res.headers.get("content-type")?.includes("text/event-stream") && res.headers.get("x-neuroroute-mock") === "1", "incorrect stream status or headers");
    const parser = createSseParser(), decoder = new TextDecoder(), events: StreamEvent[] = [];
    let chunks = 0, first = 0, last = 0, wire = "";
    const reader = res.body!.getReader();
    for (;;) {
        const { value, done } = await reader.read();
        if (done)
            break;
        last = performance.now();
        if (!chunks++)
            first = last;
        const s = decoder.decode(value, { stream: true });
        wire += s;
        events.push(...parser.push(s));
    }
    safe(wire);
    if (events.length > longest.events)
        longest = { events: events.length, chunks, ms: Math.round(last - first) };
    const kinds = events.map(e => e.type === "step" && e.step.name === "receipt vision" ? "visionStep" : e.type === "step" && e.step.name === "estimate" ? "estimateStep" : e.type).join(" ");
    expect(/^(?:visionStep )?(?:(?:estimateStep )?estimate )?plan (?:(?:step )*(?:confidence )?escalate )*(?:step )+(?:confidence )?final done$/.test(kinds) ||
        /^(?:visionStep )?(?:(?:estimateStep )?estimate )?plan (?:(?:step )*(?:confidence )?escalate )*(?:step )*error done$/.test(kinds), "invalid event sequence: " + kinds);
    const terminal = events.filter(e => e.type === "final" || e.type === "error");
    expect(terminal.length === 1, "ambiguous terminal event");
    const state = events.reduce(reduceEvent, { ...initialState(), status: "running" as const } as ReturnType<typeof initialState>);
    if (state.final) {
        completed++;
        for (const k of ["costUsd", "inputTokens", "outputTokens"] as const)
            expect(Math.abs(state.final[k] - state.totals[k]) <= 1e-9, "stream accounting mismatch");
    }
    return { events, state, result: state.final };
}
const deposit = "What is the minimum opening deposit?", fee = "If I transfer 2500 dollars internationally, how much is the fee and what is the total I pay?";
async function api() {
    await check("redact sensitive input in stream and mock log", async () => {
        const marker = "test-key-1234567890";
        const { result } = await stream("QA redaction check " + marker, { mode: "fast" });
        expect(result && result.query.includes("[redacted]"), "stream did not redact the supplied credential");
        const last = readFileSync("logs/mock-requests.jsonl", "utf8").trimEnd().split("\n").at(-1)!;
        expect(!last.includes(marker) && JSON.parse(last).query === result.query, "stored query was not redacted");
    });
    for (const [name, query, path, mode] of [["greeting", "Hello!", "fast", "chitchat"], ["opening deposit", deposit, "fast", "normal"], ["fee arithmetic", fee, "deep", "normal"], ["fraud", "Someone made an unauthorized transfer from my account, what should I do?", "deep", "normal"]]) {
        await check(name, async () => {
            const { result, events } = await stream(query);
            expect(result?.pathTaken === path && events.some(e => e.type === "confidence" && e.parts.mode === mode && Number.isFinite(e.score)), "unexpected path or confidence");
            if (name === "greeting")
                expect(!result.escalations && !result.trace.some(s => s.name === "verify"), "unexpected verification");
            if (name === "fee arithmetic")
                expect(["tool:calculator", "verify"].every(n => result.trace.some(s => s.name === n)), "missing calculation or verification");
        });
    }
    await check("receipt routed through vision, calculator and verification", async () => {
        const data = readFileSync("public/transfer-receipt.png").toString("base64");
        const {result} = await stream("What is the transfer fee and total for this amount?", {media:{mediaType:"image/png",data}});
        expect(result?.trace[0]?.name === "receipt vision" && result.trace.some(s => s.name === "tool:calculator") &&
          result.trace.some(s => s.name === "verify") && result.answer.includes("2553"), "receipt pathway incomplete");
    });
    await check("demo escalation", async () => { const { result, state } = await stream(deposit, { demoEscalation: true }); expect(result?.pathsTried?.join() === "fast,standard,deep" && result.escalations === 2 && state.attempts.filter(a => a.state === "abandoned").length === 2, "expected two abandoned attempts"); });
    await check("demo greeting", async () => expect((await stream("Hello!", { demoEscalation: true })).result?.escalations === 0, "greeting escalated"));
    await check("abstention", async () => { const { result } = await stream(deposit + " [mock:abstain]"); expect(result?.escalations === 2 && result.needsReview && result.reviewReason, "an abstention despite matching evidence must escalate and end in review"); });
    await check("abstention without policy evidence", async () => {
        const {result} = await stream("What is zylmoriquux? [mock:abstain]");
        expect(result && !result.escalations && !result.needsReview, "missing evidence should allow an honest abstention");
    });
    await check("low confidence", async () => { const { result } = await stream(deposit + " [mock:lowconf]"); expect(result?.pathTaken === "deep" && result.escalations === 2 && result.needsReview && result.reviewReason, "missing terminal review reason"); });
    await check("provider error", async () => { const { events } = await stream(deposit + " [mock:fail]"); expect(events.some(e => e.type === "error" && e.message && e.details), "missing error details"); });
    for (const mode of ["fast", "standard", "deep"])
        await check("fixed " + mode, async () => { const { result, events } = await stream(deposit, { mode }); expect(result?.pathsTried?.join() === mode && !result.escalations && !events.some(e => e.type === "estimate" || e.type === "confidence" || (e.type === "step" && e.step.name === "estimate")), "unexpected adaptive behavior"); });
}
async function validation() {
    for (const [label, body] of [["invalid JSON", "{"], ["empty", { query: "" }], ["whitespace", { query: " " }], ["too long", { query: "x".repeat(501) }], ["wrong type", { query: 1 }], ["unknown mode", { query: deposit, mode: "other" }], ["GET", {}]] as const)
        await check(label, async () => { const r = await request(typeof body === "string" ? body : JSON.stringify(body), label === "GET" ? "GET" : "POST"); const t = await r.text(); safe(t); expect([400, 405].includes(r.status) && typeof JSON.parse(t).message === "string" && t.length < 400, "expected short JSON validation error"); });
}
async function page(path: string, status = 200) {
    const r = await fetch(base + path, { signal: AbortSignal.timeout(10000) });
    const html = await r.text();
    safe(JSON.stringify([...r.headers]) + html);
    expect(r.status === status, "unexpected page status " + r.status);
    const visible = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
    expect(!/<[a-z][^<>]*\son[a-z]+\s*=/i.test(visible), "inline event attribute");
    return { html, visible };
}
async function pages() {
    await check("dashboard markup and current navigation", async () => { const { visible } = await page("/"); expect(/lang="en"/.test(visible) && (visible.match(/<h1\b/g) || []).length === 1 && visible.includes("MOCK MODE") && /<nav[\s\S]*?Dashboard[\s\S]*?Benchmark/.test(visible) && /<a(?=[^>]*href="\/")(?=[^>]*aria-current="page")/.test(visible), "missing dashboard markup"); }, blocked);
    await check("mock charts, tables and caveats", async () => {
        const { visible } = await page("/benchmark?run=mock-check");
        const s = Summary.parse(JSON.parse(readFileSync("results/mock-check/summary.json", "utf8")));
        const plain = visible.replace(/<[^>]*>/g, " ");
        expect(["MOCK DATA", "Accuracy with 95% Wilson intervals", "Average cost per query", "Cost against accuracy", "Accuracy by tier", "NeuroRoute paths", "Model latency", "Overall results by system", s.headline, ...s.caveats].every(v => visible.includes(v)) && (visible.match(/Show data table/g) || []).length === 6 && !/\b(?:undefined|NaN|Infinity|null)\b|\[object Object\]/.test(plain), "incorrect benchmark HTML");
    }, blocked);
    await check("published or empty state", async () => { const { visible } = await page("/benchmark"); expect(visible.includes("Overall results by system") || visible.includes("npm run bench -- --split test --yes --publish"), "missing benchmark state"); }, blocked);
    for (const name of ["../x", "a/b", "nonexistent", "", "a".repeat(100)])
        await check("invalid run " + name.slice(0, 12), async () => expect((await page("/benchmark?run=" + encodeURIComponent(name))).visible.includes("Run unavailable"), "missing friendly state"), blocked);
    await check("404 uses layout", async () => expect((await page("/nope", 404)).visible.includes("Dashboard"), "missing navigation"), blocked);
    await check("plain text rendering", async () => {
        const dir = join("results", "mock-qa-xss");
        mkdirSync(dir);
        try {
            const data = "results/mock-check/", records = readFileSync(data + "results.jsonl", "utf8").trim().split("\n");
            const marker = "<qa-text>literal</qa-text>";
            const r = JSON.parse(records[0]);
            r.query = marker;
            records[0] = JSON.stringify(r);
            writeFileSync(join(dir, "results.jsonl"), records.join("\n") + "\n");
            writeFileSync(join(dir, "summary.json"), readFileSync(data + "summary.json"));
            const { visible } = await page("/benchmark?run=mock-qa-xss");
            expect(visible.includes("&lt;qa-text&gt;literal&lt;/qa-text&gt;") && !visible.includes(marker), "markup was not escaped");
        }
        finally {
            for (const f of ["results.jsonl", "summary.json"])
                rmSync(join(dir, f), { force: true });
            const { rmdirSync } = await import("node:fs");
            rmdirSync(dir);
        }
    }, blocked);
    await check("non-mock build and page comparison", () => { }, "hard rule requires mock mode for every build and server");
}
async function abortCheck() {
    const before = mockLog(), abort = new AbortController(), r = await request(JSON.stringify({ query: fee }), "POST", undefined, abort.signal);
    const reader = r.body!.getReader(), parser = createSseParser(), decoder = new TextDecoder();
    for (;;) {
        const { value, done } = await reader.read();
        expect(!done, "no event before cancellation");
        const data = decoder.decode(value, { stream: true });
        safe(data);
        if (parser.push(data).length)
            break;
    }
    abort.abort();
    await reader.cancel().catch(() => { });
    await delay(150);
    expect((await stream("Hello!")).result?.pathTaken === "fast", "server did not recover");
    const extra = mockLog() - before - 1;
    expect(extra === 0 || extra === 1, "unexpected abort log count");
    completed += extra;
    notes.push("Abort: " + extra + " additional mock log line(s).");
}
async function limited() {
    const key = "qa-rate-window";
    for (let i = 0; i < 10; i++)
        await stream("Hello!", {}, key);
    for (let i = 0; i < 2; i++) {
        const r = await request(JSON.stringify({ query: "Hello!" }), "POST", key);
        const t = await r.text();
        safe(t);
        expect(r.status === 429 && Number(r.headers.get("retry-after")) > 0 && typeof JSON.parse(t).message === "string" && t.length < 400, "expected 429, retry interval and short JSON");
    }
    notes.push("Two requests were rejected after ten admissions. reserve() returns before recording rejected requests.");
}
function validateRun(dir: string, n: number) {
    const records = readFileSync(join(dir, "results.jsonl"), "utf8").trim().split("\n").map(l => BenchRecord.parse(JSON.parse(l)));
    const summary = Summary.parse(JSON.parse(readFileSync(join(dir, "summary.json"), "utf8")));
    expect(records.length === n && new Set(records.map(r => r.id + "/" + r.system)).size === n, "wrong pair count");
    for (const s of summary.systems) {
        const subset = records.filter(r => r.system === s.system);
        expect(subset.length === s.overall.n && subset.every(r => r.costUsd >= 0) && Math.abs(subset.reduce((a, r) => a + r.costUsd, 0) - s.overall.totalCostUsd) < 1e-9 && s.overall.accuracy === subset.filter(r => r.correct && r.error === null).length / subset.length, "cost, count or accuracy mismatch");
    }
    return { records, summary };
}
async function runner() {
    const prefix = "qa-" + randomUUID().slice(0, 8);
    const args = (name: string, limit = 5) => ["--mock", "--split", "all", "--systems", "small,medium,large,neuroroute", "--limit", String(limit), "--run-id", prefix + name];
    const bench = (args: string[], env?: Record<string, string>) => script("scripts/run-benchmark.ts", args, env);
    const dir = (name: string) => "results/mock-" + prefix + name;
    await check("20 unique records and totals", async () => { expect(await bench(args("fresh")).done === 0, "fresh run failed"); validateRun(dir("fresh"), 20); });
    await check("completed resume performs no work", async () => { const file = join(dir("fresh"), "results.jsonl"), bytes = readFileSync(file), before = mockLog(); expect(await bench([...args("fresh"), "--resume"]).done === 0, "resume failed"); expect(bytes.equals(readFileSync(file)) && before === mockLog(), "completed run changed"); });
    await check("small-tier errors isolated", async () => {
        expect(await bench(args("retry"), { MOCK_FAIL_TIERS: "small" }).done === 0, "error run stopped");
        const { records, summary } = validateRun(dir("retry"), 20);
        expect(records.every(r => (r.error !== null) === (r.system === "small")) && summary.systems.find(s => s.system === "small")?.overall.errors === 5, "unexpected errors");
    });
    await check("retry replaces only failures", async () => {
        const before = validateRun(dir("retry"), 20).records;
        expect(await bench([...args("retry"), "--resume", "--retry-errors"]).done === 0, "retry failed");
        const { records, summary } = validateRun(dir("retry"), 20);
        expect(summary.meta.retriedRecords === 5 && records.every((r, i) => r.error === null && (before[i].error !== null ? r.retried : JSON.stringify(r) === JSON.stringify(before[i]))) && !readdirSync(dir("retry")).some(f => f.endsWith(".tmp")), "incorrect replacements or leftover temp file");
    });
    await check("mock publication refused", async () => { const p = bench([...args("unpublished"), "--publish"]); expect(await p.done !== 0 && p.output().includes("Publishing simulated data is disabled"), "mock publication was not refused"); });
    await check("interrupt and resume", async () => {
        const options = args("interrupt", 15), file = join(dir("interrupt"), "results.jsonl"), p = bench([...options, "--delay-ms", "120"]);
        try {
            const end = Date.now() + 15000;
            while (!lines(file) && Date.now() < end && p.child.exitCode === null)
                await delay(50);
            await delay(1500);
        }
        finally {
            kill(p.child);
            await p.done;
        }
        let text = readFileSync(file, "utf8");
        const last = text.lastIndexOf("\n");
        const complete = text.slice(0, last).split("\n");
        expect(complete.length > 0 && complete.length < 60, "interruption missed the active run");
        complete.forEach(l => BenchRecord.parse(JSON.parse(l)));
        notes.push("Interrupted after " + complete.length + " complete pairs; partial tail observed: " + Boolean(text.slice(last + 1)) + ".");
        // Also exercise deterministic recovery when the interruption lands inside an append.
        text = text.slice(0, last + 1) + '{"incomplete":';
        writeFileSync(file, text);
        expect(await bench([...options, "--resume"]).done === 0, "partial-line resume failed");
        validateRun(dir("interrupt"), 60);
    });
    for (const arg of [["mock-" + prefix + "retry"], ["mock-" + prefix + "retry", "--check"], ["../x"], ["a/b"]]) {
        await check("audit " + arg.join(" "), async () => {
            const p = script("scripts/audit-benchmark-results.ts", arg);
            const code = await p.done;
            if (arg[0].includes("/"))
                expect(code !== 0, "invalid folder accepted");
            else if (arg.length === 2)
                expect(code === 0 && p.output().trim() === "audit check OK", "audit check failed");
            else
                expect(!code && ["RUN", "ERRORS", "ALL-WRONG", "ONLY-ONE-RIGHT", "PARTIAL"].every(s => p.output().includes(s)), "missing audit sections");
        });
    }
}
async function main() {
    try {
        if (process.platform === "win32") {
            // Probe a direct child with no descendants before starting a shell-owned server.
            const probe = start(process.execPath, ["-e", "setInterval(()=>{},60000)"]);
            treeCleanupAvailable = !!probe.child.pid && killTree(probe.child.pid);
            if (!treeCleanupAvailable) probe.child.kill();
            await probe.done;
        }
        if (!process.argv.includes("--skip-build"))
            await check("production build", async () => expect(await start("npm", ["run", "build"], {}, true).done === 0, "production build failed"));
        if (!existsSync("results/mock-check/summary.json"))
            await check("mock benchmark fixture", async () => expect(await start("npm", ["run", "bench:mock"], {}, true).done === 0, "fixture creation failed"));
        const before = mockLog(), real = lines("logs/requests.jsonl");
        await server("API", async () => { await api(); await check("abort and recover", abortCheck); });
        await server("Validation", validation);
        await server("Pages", pages);
        await server("Rate limit", async () => await check("ten admissions then 429", limited));
        group = "Logging";
        await check("mock completions", () => expect(mockLog() - before === completed, "mock log and completed runs differ"));
        group = "Process";
        await check("three instant retry attempts", async () => {
            process.env.MOCK_FAIL_TIERS = "small";
            let attempts = 0;
            const t = performance.now();
            try {
                await assert.rejects(callBudget.run({ reserve: () => { attempts++; }, complete: () => { } }, () => callLLM({ tier: "small", prompt: "Hello!" })), { statusCode: 503 });
                expect(attempts === 3 && performance.now() - t < 1000, "incorrect retry timing or count");
            }
            finally {
                delete process.env.MOCK_FAIL_TIERS;
            }
        });
        const { runQuery } = await import("../src/core/orchestrator");
        for (const tiers of ["small", "small,medium,large"])
            await check("orchestrator failure " + tiers, async () => {
                process.env.MOCK_FAIL_TIERS = tiers;
                try {
                    const events = [];
                    for await (const e of runQuery(deposit))
                        events.push(e);
                    safe(JSON.stringify(events));
                    expect(tiers === "small" ? events.some(e => e.type === "final" && e.result.pathTaken === "standard") && events.some(e => e.type === "escalate" && e.reason.includes("503")) : events.at(-1)?.type === "error", "incorrect recovery");
                }
                finally {
                    delete process.env.MOCK_FAIL_TIERS;
                }
            });
        for (const [path, args] of [["scripts/ask.ts", ["Hello!"]], ["scripts/smoke-models.ts", []], ["scripts/probe-latency.ts", ["--calls", "1", "--tier", "small"]]] as const) {
            await check("mock CLI skips dotenv: " + path, async () => {
                const guard = "import dotenv from 'node:module';const require=dotenv.createRequire(process.cwd()+'/package.json');require('dotenv').config=()=>process.exit(91)";
                const child = start(process.execPath, ["--import", "data:text/javascript," + encodeURIComponent(guard), "--import", "tsx", path, ...args]);
                expect(await child.done === 0, "mock CLI failed or attempted dotenv configuration");
            });
        }
        group = "Benchmark";
        await runner();
        group = "Logging";
        await check("real log unchanged", () => expect(lines("logs/requests.jsonl") === real, "real request count changed"));
    }
    finally {
        cleanup();
        notes.push("Longest completed stream: " + longest.events + " events, " + longest.chunks + " chunks over " + longest.ms + " ms.");
        const summary = "qa: " + rows.filter(r => r.status === "PASS").length + " passed, " + rows.filter(r => r.status === "FAIL").length + " failed, " + rows.filter(r => r.status === "SKIP").length + " skipped";
        console.table(rows);
        console.log(notes.join("\n") + "\n" + summary);
        writeFileSync(join(folder, "qa-report.txt"), ["Group\tCheck\tStatus\tMilliseconds\tReason", ...rows.map(r => [r.group, r.name, r.status, r.ms, r.reason].join("\t")), ...notes, summary].join("\n") + "\n");
    }
}
main().catch(() => { console.error("QA setup did not complete"); process.exitCode = 1; });
