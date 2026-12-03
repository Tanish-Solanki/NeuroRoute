export function resolveRunName(name: unknown): string | null {
  return typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(name)
    && !name.includes("..") && !/\s/.test(name) ? name : null;
}
