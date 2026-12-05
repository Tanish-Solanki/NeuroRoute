"use client";

import type { MediaInput } from "@/core/media";
import { useEffect, useRef, useState } from "react";
import { initialState, reduceEvent, startRun, type Mode } from "@/lib/runState";
import { createSseParser } from "@/lib/sse";

export function useRun() {
  const [state, setState] = useState(initialState);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => { current.current?.abort(); current.current = null; }, []);
  useEffect(() => {
    if (state.status !== "running") return;
    const timer = setInterval(() => setState(s => s.status === "running" && s.startedAt !== null
      ? { ...s, elapsedMs: Date.now() - s.startedAt } : s), 120);
    return () => clearInterval(timer);
  }, [state.status]);

  async function run(query: string, mode: Mode, demoEscalation: boolean, media?: MediaInput) {
    if (current.current || !query.trim()) return;
    const controller = new AbortController();
    current.current = controller;
    const start = Date.now();
    setState(startRun(query.trim(), mode, start));
    try {
      const response = await fetch("/api/route", { method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, mode, demoEscalation, media }) });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const retry = response.headers.get("Retry-After");
        throw new Error((body?.message || `Request failed (${response.status}).`) + (retry ? ` Retry in ${retry}s.` : ""));
      }
      if (!response.body) throw new Error("The server returned an empty stream.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser();
      let terminal = false;
      try {
        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (controller.signal.aborted) return;
          for (const event of parser.push(decoder.decode(value, { stream: !done }))) {
            if (event.type === "ping" || event.type === "done") continue;
            if (event.type === "final" || event.type === "error") terminal = true;
            setState(s => ({ ...reduceEvent(s, event), elapsedMs: Date.now() - start }));
          }
          if (done || terminal) break;
        }
        if (!terminal && !controller.signal.aborted) throw new Error("The stream closed before a result arrived.");
      } finally { reader.releaseLock(); }
    } catch (err) {
      if (!controller.signal.aborted) setState(s => reduceEvent(s, { type: "error", message: err instanceof Error ? err.message : "Connection failed." }));
    } finally {
      if (current.current === controller) current.current = null;
    }
  }

  function stop() {
    current.current?.abort();
    current.current = null;
    setState(s => ({ ...s, stopped: true, status: "done", elapsedMs: Date.now() - (s.startedAt ?? Date.now()),
      attempts: s.attempts.map(a => a.state === "running" ? { ...a, state: "abandoned" } : a) }));
  }
  return { state, run, stop };
}
