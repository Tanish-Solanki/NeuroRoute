# NeuroRoute

NeuroRoute is a PayNest banking-support demo for **SNH-AI-02**. Each request gets a plan, a compute budget, a confidence check and a stopping decision. The dashboard streams the actual steps, including abandoned attempts and their costs.

## Run the offline demo

From PowerShell in the repository, with dependencies installed:

```powershell
$env:LLM_MOCK = "1"
$env:NODE_ENV = "test"
npm run bench:mock
npm run build
npm run start -- --hostname 127.0.0.1
```

Open the localhost address printed by Next.js. Test mode keeps local provider credentials out of the demo. The mock banner identifies simulated model output. The benchmark page offers the offline run when there is no published result.

## Try three routes

| Input | What to inspect |
|---|---|
| Greeting | The estimator skips policy search. The small model answers and the confidence check stops the run. |
| What is the minimum opening deposit? | The fast path retrieves PayNest evidence. The trace lists matched documents. Enable Demo escalation to exercise a higher confidence target. |
| Try sample receipt | Submit the prefilled question. The sample contains a USD 2,500 international transfer. Vision extraction supplies the principal, the calculator evaluates the fee and total, and a verifier checks the answer. The expected fee is $53 and total is $2,553. |

The form accepts PNG, JPEG or WAV up to 1 MB. A compatible large-tier provider model reads the attachment in live mode. Its output is validated as a USD amount and transfer type before routing. Unreadable or unsupported inputs can be resubmitted as text. Offline media extraction is a deterministic fixture for the included synthetic receipt. Audio and other files need a compatible live provider. Media bytes are excluded from request logs.

## Comparing the router with fixed pipelines

Run `npm run bench:retrieval` for a provider-free measurement of the user prompt constructed by the app. On the four included inputs, always retrieving two passages produced **3,335 bytes** and adaptive retrieval produced **872 bytes**. Both arms included the same passages for the deposit question. This measures prompt payload on a greeting-heavy sample; latency, billing and answer quality require separate measurements.

Run `npm run bench -- --mock --split test` to simulate the four systems on the 70 held-out text queries. One complete offline run scored 9/70 for both NeuroRoute and Always large with 27.5% lower simulated cost for NeuroRoute. These results exercise routing and accounting; they do not measure real model quality.

For a live evaluation, configure models, prices, provider credentials and quota locally. Use identical test IDs and a fixed revision for all systems. The primary target is lower mean list-price cost than Always large with an accuracy drop of at most 3 percentage points. Report coverage, errors, both accuracies, paired disagreements, p50/p90 model time and cost per correct answer. The benchmark measures text queries; media functionality has separate checks. A missing-evidence abstention can stop immediately. An abstention despite relevant evidence escalates and may finish in review.

After approving the provider budget, run a fresh test split in live mode with `npm run bench -- --split test --yes --publish`. Mock mode must be off for publication. Partial runs and runs with execution errors cannot be published. Preserve the run ID and original settings for resume or retry.

## Verification

`npm run verify` runs lint, types, selftests, dataset validation, the mock benchmark, audit and production build. `npm run qa -- --skip-build` exercises a built production app on loopback, including streamed totals, receipt routing, input validation, logging, cancellation, rate limiting and benchmark recovery.
