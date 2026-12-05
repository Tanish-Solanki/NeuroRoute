import { MediaInput } from "@/core/media";
import { z } from "zod";
import { describeError, redactSecrets } from "@/core/errors";
import { runQuery } from "@/core/orchestrator";
import { logResult } from "@/core/tracker";
import { formatSse, type StreamEvent } from "@/lib/sse";

const bodySchema = z.object({
  query: z.string().trim().min(1).max(500), mode: z.enum(["adaptive", "fast", "standard", "deep"]).default("adaptive"),
  media: MediaInput.optional(),
  demoEscalation: z.boolean().optional(),
});

// Per-process, best-effort limits. The hosting proxy must supply the client address.
const clients = new Map<string, number[]>();
let active = 0;
function reserve(key: string): number {
  const now = Date.now();
  for (const [client, times] of clients) {
    if (times[times.length - 1] <= now - 60_000) clients.delete(client);
  }
  const recent = (clients.get(key) ?? []).filter(time => time > now - 60_000);
  if (recent.length >= 10) return Math.ceil((recent[0] + 60_000 - now) / 1000);
  if (active >= 2) return 1;
  clients.set(key, [...recent, now]);
  active++;
  return 0;
}

export async function GET() {
  return Response.json({ message: "Use POST to submit a query." }, { status: 405, headers: { Allow: "POST" } });
}

export async function POST(request: Request) {
  const headers: Record<string,string> = process.env.LLM_MOCK === "1" ? { "X-NeuroRoute-Mock": "1" } : {};
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (reader) try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 1410000) {
        await reader.cancel();
        return Response.json({message:"Use an attachment of 1 MB or less."}, {status:413, headers});
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let json: unknown;
  try { json = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { json = null; }
  const body = bodySchema.safeParse(json);
  if (!body.success) return Response.json({ message: "Send a query of 1–500 characters and a valid mode. Attachments must be PNG, JPEG or WAV, up to 1 MB." }, { status: 400, headers });
  const { query, mode, demoEscalation } = body.data;
  const key = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
  const retry = reserve(key);
  if (retry) return Response.json({ message: "Run limit reached." }, { status: 429, headers: { ...headers, "Retry-After": String(retry) } });

  const options = mode === "adaptive" ? { escalate: true, minConfidence: demoEscalation ? 0.99 : undefined } : { forcePath: mode };
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (event: StreamEvent) => {
        if (closed) return;
        const safe = JSON.parse(JSON.stringify(event, (_, v: unknown) => typeof v === "string" ? redactSecrets(v) : v));
        controller.enqueue(encoder.encode(formatSse(safe)));
      };
      const timer = setInterval(() => {
        if (!closed) controller.enqueue(encoder.encode(": ping\n\n"));
      }, 15_000);
      const close = (cancelled = false) => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        request.signal.removeEventListener("abort", abort);
        if (!cancelled) controller.close();
      };
      const abort = () => close();
      stop = () => close(true);
      request.signal.addEventListener("abort", abort, { once: true });
      if (request.signal.aborted) close();

      void (async () => {
        try {
          if (closed) return;
          for await (const event of runQuery(query, { ...options, media: body.data.media })) {
            if (closed) break;
            if (event.type === "final") await logResult(event.result);
            send(event);
            if (closed) break;
          }
        } catch (err) {
          send({ type: "error", message: "Unable to complete this run.", details: describeError(err) });
        } finally {
          // Keep the slot while an already-started model call is settling after disconnect.
          active--;
          if (!closed) { send({ type: "done" }); close(); }
        }
      })();
    },
    cancel() { stop(); },
  });
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive", "X-Accel-Buffering": "no",
    ...headers,
  } });
}
