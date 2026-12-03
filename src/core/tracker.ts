import { appendFile, mkdir, readFile } from "node:fs/promises";
import { Result } from "./types";
import { redactSecrets } from "./errors";

const logPath = () => process.env.LLM_MOCK === "1" ? "logs/mock-requests.jsonl" : "logs/requests.jsonl";

export async function logResult(result: Result): Promise<void> {
  const line = JSON.stringify(Result.parse(result), (_, value: unknown) =>
    typeof value === "string" ? redactSecrets(value) : value);
  await mkdir("logs", { recursive: true });
  await appendFile(logPath(), line + "\n", "utf8");
}

export async function readLog(): Promise<Result[]> {
  let contents: string;
  try {
    contents = await readFile(logPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return contents.split(/\r?\n/).filter(Boolean).map((line) => {
    const entry = JSON.parse(line);
    if (entry.wallClockMs !== undefined) return Result.parse(entry);

    // Older rows stored elapsed time in latencyMs.
    const result = Result.parse({ ...entry, wallClockMs: entry.latencyMs });
    result.latencyMs = result.trace.reduce((sum, step) => sum + step.latencyMs, 0);
    return result;
  });
}
