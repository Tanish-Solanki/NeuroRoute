# NeuroRoute: instructions for Codex

## Project
Adaptive AI router. Each request gets an estimated complexity, a planned
path (fast / standard / deep), a confidence check and automatic escalation.
Cost and latency are tracked per request.

## Stack
Next.js (App Router), TypeScript (strict), Tailwind, shadcn/ui, Recharts,
Zod, Vercel AI SDK, tsx for scripts. No database: JSONL logs and
TF-IDF keyword search over data/kb with no embeddings.

## Architecture rules
- All logic lives in src/core/. UI and API routes only call into it.
- The orchestrator is an async generator that yields StepEvents. The
  dashboard (SSE) and the benchmark script both consume it.
- Validate all model JSON with Zod. If parsing fails, fall back to rules.
- Escalate at most twice. Always enforce the step cap.
- Cache all model calls in cache/ during development.

## Conventions
- Small, focused changes. One logical piece of work per commit.
- Run npm run lint and npm run build after changes. Fix failures before
  finishing the task.
- Do not add dependencies or change src/core/types.ts unless the task says so.

## Git rules
- Each Commit block has at most 8 commits (fewer is better). Group related files into one commit with a plain message.
- You may run read-only git commands (git status, git diff, git log).
- Do not run git add, git commit or git push. The sandbox cannot write
  to .git. I run the commits myself.
- When a task is done, finish your reply with a "Commit block": a single
  PowerShell code block I can paste as is. It must contain, in order:
  for each logical piece of work, a git add listing only the specific
  files for that piece, then a git commit -m line. End the block with
  git push. Never use git add . or git add -A.
- Keep messages short, lowercase and plain, like a developer wrote them.
  Good: "add zod types for plan and result"
  Good: "fix estimator crash when json is malformed"
  Not good: "feat(core): implement comprehensive type system"
- No emojis, no conventional-commit prefixes, no co-author lines, no
  tool signatures or mentions of AI in messages.
- Never include .env files, keys, cache/ or node_modules in a commit.

## Safety
- Work only inside D:\NeuroRoute.
- Never print or log API keys. Keys live in .env.local only.
