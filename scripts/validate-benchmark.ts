import { readdirSync, readFileSync } from "node:fs";
import { z } from "zod";

const rowSchema = z.object({
  id: z.string(), query: z.string().min(1), tier: z.enum(["easy", "moderate", "hard"]), gold: z.string().min(1),
  must_include: z.array(z.string().min(1)).min(1).max(3), needs_retrieval: z.boolean(),
  source_docs: z.array(z.string()), split: z.enum(["dev", "test"]), computed: z.boolean(),
});
const docs = new Map(readdirSync("data/kb").filter(f => f.endsWith(".md")).map(f =>
  [f.slice(0, -3), readFileSync("data/kb/" + f, "utf8").toLowerCase()]));
const lines = readFileSync("data/benchmark.jsonl", "utf8").replace(/\r?\n$/, "").split(/\r?\n/);
const tiers = { easy: 0, moderate: 0, hard: 0 };
const splits = { dev: 0, test: 0 };
const seen = new Set<string>();
let problems = 0;
function problem(id: string, message: string) {
  console.error(id, message);
  problems++;
}

for (const [index, line] of lines.entries()) {
  const expected = "q" + String(index + 1).padStart(2, "0");
  let object;
  try { object = JSON.parse(line); } catch { problem(expected, "invalid JSON"); continue; }
  const parsed = rowSchema.safeParse(object);
  if (!parsed.success) { problem(expected, parsed.error.message); continue; }
  const row = parsed.data;
  tiers[row.tier]++;
  splits[row.split]++;
  if (seen.has(row.id)) problem(row.id, "duplicate id");
  seen.add(row.id);
  if (row.id !== expected) problem(row.id, "expected " + expected);
  if (row.split !== (index < 30 ? "dev" : "test")) problem(row.id, "incorrect split");
  if (row.needs_retrieval && !row.source_docs.length) problem(row.id, "missing source");
  for (const source of row.source_docs) if (!docs.has(source)) problem(row.id, "unknown source " + source);
  for (const token of row.must_include) {
    if (token !== token.toLowerCase() || !row.gold.toLowerCase().includes(token)) problem(row.id, "invalid must_include " + token);
    if (!row.computed && /\d/.test(token) && !row.source_docs.some(doc => docs.get(doc)?.includes(token))) {
      problem(row.id, "missing numeric source for " + token);
    }
  }
}
if (lines.length !== 100) problem("benchmark", "expected 100 queries");
if (tiers.easy !== 40 || tiers.moderate !== 35 || tiers.hard !== 25) problem("benchmark", "incorrect tier counts");
if (splits.dev !== 30 || splits.test !== 70) problem("benchmark", "incorrect split counts");
console.log(`benchmark: ${lines.length} queries, ${tiers.easy}/${tiers.moderate}/${tiers.hard}, ${problems} problems`);
if (problems) process.exitCode = 1;
