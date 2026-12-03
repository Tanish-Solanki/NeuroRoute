import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { resolveRunName } from "../bench/runDir";
import { BenchRecord, Summary } from "../bench/schema";

const root = () => join(process.cwd(), "results");

async function directory(path: string) {
  if (!(await lstat(path)).isDirectory()) throw new Error("invalid directory");
}

async function contents(folder: string, filename: string) {
  const path = join(folder, filename);
  if (!(await lstat(path)).isFile()) throw new Error("invalid file");
  return readFile(path, "utf8");
}

async function summaryFrom(folder: string) {
  return Summary.parse(JSON.parse(await contents(folder, "summary.json")));
}

export async function loadRun(name: string) {
  if (!resolveRunName(name)) return { ok: false, reason: "invalid file" } as const;
  try {
    const folder = join(root(), name);
    await directory(root());
    await directory(folder);
    const [summary, lines] = await Promise.all([summaryFrom(folder), contents(folder, "results.jsonl")]);
    const records = lines.trim() ? lines.trim().split(/\r?\n/).map(line => BenchRecord.parse(JSON.parse(line))) : [];
    return { ok: true, summary, records } as const;
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    return { ok: false, reason: missing ? name === "latest" ? "no published benchmark yet" : "not found" : "invalid file" } as const;
  }
}

export async function listRuns() {
  try {
    await directory(root());
    const entries = await readdir(root(), { withFileTypes: true });
    const runs = await Promise.all(entries.filter(e => e.isDirectory() && resolveRunName(e.name)).map(async e => {
      try { return { name: e.name, mock: (await summaryFrom(join(root(), e.name))).meta.mock }; }
      catch { return null; }
    }));
    return runs.filter(r => r !== null).sort((a, b) => a.name.localeCompare(b.name));
  } catch { return []; }
}
