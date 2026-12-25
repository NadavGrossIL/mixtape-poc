import { useEffect, useRef, useState } from "react";
import type { RunsSnapshot } from "../types.ts";

// The runs page's data: GET /api/runs, polled. A poll, not a stream: each
// answer is the whole snapshot, so a dropped connection or a redeploy costs
// one missed beat and nothing to resume; the owner check runs on every poll.
// Every 2 s while a run is in flight (the rows grow between polls on the
// local clock, anchored to the server's), every 10 s when the fleet is idle,
// and not at all while the tab is hidden.
//
// The owner state comes from the API's own answer (401/403), not from
// /auth/status: the server is the one that decides, and locally the two
// can disagree.

type RunsState =
  | { kind: "loading" }
  | { kind: "not-owner" }
  | { kind: "unavailable" } // an older server, or the route failed
  | { kind: "ready"; snap: RunsSnapshot; receivedAt: number; offset: number; stale: boolean };

const FAST_MS = 2000;
const SLOW_MS = 10_000;

export default function useRuns(): RunsState {
  const [state, setState] = useState<RunsState>({ kind: "loading" });
  const last = useRef<RunsSnapshot | null>(null);

  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    let fetchedAt = 0;

    async function poll() {
      if (!alive) return;
      if (document.visibilityState === "hidden") return schedule(SLOW_MS);
      // a snapshot over a minute old is re-fetched whole even if no run
      // changed: "last hour" and "today" move with the clock
      const fresh = last.current && Date.now() - fetchedAt < 60_000;
      const rev = fresh ? last.current?.rev : undefined;
      try {
        const r = await fetch(`/api/runs${rev ? `?rev=${rev}` : ""}`, { headers: { Accept: "application/json" } });
        if (r.status === 401 || r.status === 403) {
          if (alive) setState({ kind: "not-owner" });
          return; // nothing to poll for
        }
        const type = r.headers.get("content-type") || "";
        if (!r.ok || !type.includes("application/json")) throw new Error(`status ${r.status}`);
        const body = (await r.json()) as RunsSnapshot | { unchanged: true; now: number };
        const receivedAt = Date.now();
        if ("unchanged" in body) {
          const snap = last.current;
          if (snap && alive) setState({ kind: "ready", snap, receivedAt, offset: body.now - receivedAt, stale: false });
        } else {
          last.current = body;
          fetchedAt = receivedAt;
          if (alive) setState({ kind: "ready", snap: body, receivedAt, offset: body.now - receivedAt, stale: false });
        }
      } catch {
        if (!alive) return;
        // keep the last good picture on screen, marked stale; no data at all
        // means the route isn't there
        setState((s) => (s.kind === "ready" ? { ...s, stale: true } : { kind: "unavailable" }));
      }
      const running = last.current ? last.current.summary.all.all.running > 0 : false;
      schedule(running ? FAST_MS : SLOW_MS);
    }

    function schedule(ms: number) {
      window.clearTimeout(timer);
      timer = window.setTimeout(poll, ms);
    }

    const onVisible = () => {
      if (document.visibilityState === "visible") schedule(0);
    };
    document.addEventListener("visibilitychange", onVisible);
    poll();
    return () => {
      alive = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return state;
}

export type { RunsState };
