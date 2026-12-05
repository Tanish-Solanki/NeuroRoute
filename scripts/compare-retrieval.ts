import assert from "node:assert/strict";
import { estimateQuery } from "../src/core/estimator";
import { withContext } from "../src/core/executors/fast";
import { plan } from "../src/core/planner";

// A controlled comparison of prompt construction. Neither arm needs a provider.
async function main() {
  process.env.LLM_MOCK = "1";
  process.env.ESTIMATOR = "hybrid";
  const cases = ["Hello!", "Hey!", "Thanks!", "What is the minimum opening deposit?"];
  const rows = [];
  for (const query of cases) {
    const { estimate, step } = await estimateQuery(query);
    assert.equal(step, null);
    const fixed = withContext(query, 2, true);
    const adaptive = withContext(query, 2, plan(estimate).retrieval);
    rows.push({ query, fixedBytes: Buffer.byteLength(fixed.prompt), adaptiveBytes: Buffer.byteLength(adaptive.prompt),
      fixedPassages: fixed.retrieved.length, adaptivePassages: adaptive.retrieved.length });
  }
  console.table(rows);
  const fixed = rows.reduce((sum,r) => sum+r.fixedBytes,0);
  const adaptive = rows.reduce((sum,r) => sum+r.adaptiveBytes,0);
  assert.equal(rows.at(-1)!.fixedBytes, rows.at(-1)!.adaptiveBytes);
  console.log(`Prompt bytes across four inputs: ${fixed} fixed, ${adaptive} adaptive, ${(100*(1-adaptive/fixed)).toFixed(1)}% fewer. Excludes shared system instructions. No provider inference.`);
}
main().catch(() => { console.error("Retrieval comparison failed."); process.exitCode = 1; });
