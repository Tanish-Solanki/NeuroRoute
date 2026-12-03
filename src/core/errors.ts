const retryStatuses = new Set([408, 429, 500, 502, 503, 504]);
const permanentStatuses = new Set([400, 401, 403, 404]);
const transientMessage = /timeout|timed out|fetch failed|ECONNRESET|ETIMEDOUT|socket|connection closed/i;

function fields(err: unknown): Record<string, unknown> {
  return typeof err === "object" && err !== null ? err as Record<string, unknown> : {};
}

export function isRetryableError(err: unknown): boolean {
  const { statusCode, isRetryable, name, message, cause } = fields(err);
  if (typeof statusCode === "number" && permanentStatuses.has(statusCode)) return false;
  if (isRetryable === true || (typeof statusCode === "number" && retryStatuses.has(statusCode))) return true;
  return [name, message ?? err, fields(cause).message ?? cause].some(value => transientMessage.test(String(value)));
}

export function redactSecrets(text: string): string {
  for (const name of ["OPENAI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "ANTHROPIC_API_KEY"]) {
    const secret = process.env[name];
    if (secret && secret.length >= 8) text = text.split(secret).join("[redacted]");
  }
  return text.replace(/\x41Iza[\w-]{30,}|sk-[\w-]{20,}/g, "[redacted]");
}

export class PipelineError extends Error {
  constructor(message: string, readonly details?: string) {
    super(message);
  }
}

export function describeError(err: unknown): string {
  if (err instanceof PipelineError && err.details) return redactSecrets(err.details);
  const { name, message, statusCode, cause, responseBody } = fields(err);
  const lines: [string, unknown][] = [
    ["name", name], ["message", message ?? String(err)], ["statusCode", statusCode],
    ["isRetryable", isRetryableError(err)], ["cause", fields(cause).message ?? cause],
  ];
  if (typeof responseBody === "string") lines.push(["responseBody", redactSecrets(responseBody).slice(0, 300)]);
  return lines.filter(([, value]) => value !== undefined).map(([key, value]) =>
    key + ": " + redactSecrets(String(value)).replace(/[\r\n]+/g, " ")
  ).join("\n");
}
