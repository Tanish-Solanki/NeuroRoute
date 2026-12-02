import { appendFile, mkdir, readFile } from "node:fs/promises";
import { Result } from "./types";

const logPath = "logs/requests.jsonl";

export async function logResult(result: Result): Promise<void> {
  const line = JSON.stringify(Result.parse(result));
  await mkdir("logs", { recursive: true });
  await appendFile(logPath, line + "\n", "utf8");
}

export async function readLog(): Promise<Result[]> {
  let contents: string;
  try {
    contents = await readFile(logPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return contents.split(/\r?\n/).filter(Boolean).map((line) => Result.parse(JSON.parse(line)));
}
