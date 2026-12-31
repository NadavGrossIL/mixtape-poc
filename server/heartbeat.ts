// The heartbeat on the run streams, kept out of the routes so it is testable
// without a server or a real clock (ADR 0003, like drain.ts).
//
// Why it exists: while the model writes, a run's stream says nothing — up to
// 17 s in the recorded runs (server/mock/) — and a proxy between here and the
// visitor may close a connection it takes for idle. A cut stream costs them a
// run already counted against their daily cap.
//
// It is an SSE COMMENT (a line that starts with ":"), not an event: readers
// skip it, and it is written straight to the response rather than through
// sendEvent (http/sse.ts), so the runs book never records it.

const HEARTBEAT_MS = 15_000;
const PING = ": ping\n\n";

// The parts of an Express response it touches.
interface HeartbeatResponse {
  readonly writableEnded: boolean;
  readonly destroyed: boolean;
  write(chunk: string): unknown;
  once(event: "close", fn: () => void): unknown;
}

interface HeartbeatOptions {
  // Injected timer: run `fn` every `ms` until the returned function is called.
  every?: (fn: () => void, ms: number) => () => void;
}

const everyInterval = (fn: () => void, ms: number) => {
  const timer = setInterval(fn, ms);
  return () => clearInterval(timer);
};

// Beats until the response closes. "close" follows a normal end as well as a
// dropped connection, so there is nothing for the route to clean up.
function startHeartbeat(res: HeartbeatResponse, { every = everyInterval }: HeartbeatOptions = {}): void {
  const stop = every(() => {
    // "close" comes a little after end(): a beat in between must not write
    if (res.writableEnded || res.destroyed) return;
    res.write(PING);
  }, HEARTBEAT_MS);
  res.once("close", stop);
}

export { startHeartbeat, HEARTBEAT_MS };
