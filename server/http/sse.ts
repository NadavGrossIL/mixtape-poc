// Server-sent events. Every event sent is driven by a real backend event.

import type { Response } from "express";
import { startHeartbeat } from "../heartbeat.ts";
import * as mockRuns from "../mockRuns.ts";

export function startStream(res: Response): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
}

export function sendEvent(res: Response, event: string, data?: unknown): void {
  // A resolver worker can outlive the response (a peer throws, the route ends
  // the stream); writing then would be an uncaught stream error.
  if (res.writableEnded || res.destroyed) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(data || {})}\n\n`);
}

// Aborts when the visitor hangs up: STOP must stop the paid work upstream too.
// "close" also fires after a normal end, which writableEnded tells apart.
export function hangUpSignal(res: Response): AbortSignal {
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });
  return abort.signal;
}

// A mock run (mockRuns.ts): recorded frames at their recorded pace. No runs
// book, no caps, no usage, no metrics.
export async function playMock(
  res: Response,
  { speed, events, label }: { speed: number; events: mockRuns.Recorded[]; label: string }
): Promise<void> {
  startStream(res);
  startHeartbeat(res); // as on a real run's stream
  const end = await mockRuns.replay(events, (e, d) => sendEvent(res, e, d), { signal: hangUpSignal(res), speed });
  console.log(`[mock] ${label} — ${end === "aborted" ? "stopped by the client" : "replayed"}`);
  res.end();
}
