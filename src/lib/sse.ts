import type { StepEvent } from "@/core/types";

export type StreamEvent = StepEvent | { type: "ping" } | { type: "done" };

export function formatSse(event: StreamEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

export function createSseParser() {
  let pending = "";
  return {
    push(chunk: string): StreamEvent[] {
      pending += chunk;
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop() ?? "";
      const events: StreamEvent[] = [];
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).replace(/^ /, "")).join("\n");
        if (!data) continue;
        try {
          const event = JSON.parse(data);
          if (event && typeof event.type === "string") events.push(event);
        } catch { /* Ignore a malformed frame and resume at the next boundary. */ }
      }
      return events;
    },
  };
}
