import { useEffect, useMemo, useState } from "react";
import useRuns from "./useRuns.ts";
import Kpis from "./Kpis.tsx";
import Waterfall from "./Waterfall.tsx";
import RunDetail from "./RunDetail.tsx";
import Failures from "./Failures.tsx";
import Searches from "./Searches.tsx";
import Attention from "./Attention.tsx";
import { ago, attention, plural, waterfallRows, WINDOW_LABEL, type SortKey, type StatusFilter } from "../runsData.ts";
import type { RunsKindFilter, RunsWindow } from "../types.ts";
import "../styles/runs.css";

// /runs — the owner's fleet view: every curator run this server kept, on
// one page. The per-run trace (RunPanel) tells a visitor what THEIR agent is
// doing; this tells the person operating the service what all of them did:
// how many, how often they work, how long they take and where that time
// goes, what broke and why, and what it cost. Same bundle as the app
// (main.tsx picks it by path); the server refuses the data to anyone but
// the owner, and this page only renders what that refusal implies.

const WINDOWS: RunsWindow[] = ["hour", "today", "all"];
const KINDS: { id: RunsKindFilter; label: string }[] = [
  { id: "all", label: "All runs" },
  { id: "new", label: "New mixtapes" },
  { id: "refine", label: "Refines" },
];

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  );
  useEffect(() => {
    const m = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!m) return;
    const on = () => setReduced(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return reduced;
}

// The server's clock, advanced locally: running rows grow between polls.
function useServerNow(offset: number | null, live: boolean, reduced: boolean): number {
  const [now, setNow] = useState(() => Date.now() + (offset ?? 0));
  useEffect(() => {
    setNow(Date.now() + (offset ?? 0));
    if (!live) return;
    const id = window.setInterval(() => setNow(Date.now() + (offset ?? 0)), reduced ? 1000 : 250);
    return () => window.clearInterval(id);
  }, [offset, live, reduced]);
  return now;
}

function Shell({ children, busy }: { children: React.ReactNode; busy?: boolean }) {
  return (
    <div className="rd" aria-busy={busy || undefined}>
      <a className="rd-skip" href="#rd-main">
        Skip to the runs
      </a>
      {children}
    </div>
  );
}

function Masthead({ children }: { children?: React.ReactNode }) {
  return (
    <header className="rd-head">
      <div className="rd-brand">
        <a className="rd-home" href="/">
          Mixtape
        </a>
        <span className="rd-slash" aria-hidden="true">
          /
        </span>
        <h1 className="rd-title">Runs</h1>
      </div>
      {children}
    </header>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main id="rd-main" className="rd-notice">
      <div className="rd-sheet rd-notice-sheet">
        <h2 className="rd-notice-title">{title}</h2>
        {children}
      </div>
    </main>
  );
}

export default function RunsPage() {
  const state = useRuns();
  const reduced = usePrefersReducedMotion();
  const [win, setWin] = useState<RunsWindow>("today");
  const [kind, setKind] = useState<RunsKindFilter>("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<SortKey>("newest");
  const [selected, setSelected] = useState<string | null>(null);
  // the "Needs a look" item the fleet is filtered to (its key, so the ids
  // follow each poll); any chip, window or kind change clears it
  const [focus, setFocus] = useState<string | null>(null);

  const ready = state.kind === "ready" ? state : null;
  const live = Boolean(ready && ready.snap.summary.all.all.running > 0);
  const now = useServerNow(ready ? ready.offset : null, live, reduced);

  useEffect(() => {
    document.title = "Runs · Mixtape";
  }, []);

  const verdict = useMemo(
    () =>
      ready
        ? attention(ready.snap.recent, {
            window: win,
            kind,
            now,
            slowestCardMs: ready.snap.summary[win][kind].timeToCard.max,
            live: !ready.stale,
          })
        : null,
    [ready, win, kind, now]
  );
  const focusItem = verdict?.kind === "act" ? (verdict.items.find((i) => i.key === focus) ?? null) : null;
  const onlyKey = focusItem ? focusItem.ids.join(",") : null;
  const only = useMemo(() => (onlyKey ? new Set(onlyKey.split(",")) : null), [onlyKey]);

  const wave = useMemo(
    () => (ready ? waterfallRows(ready.snap.recent, { window: win, kind, status, sort, now, only }) : null),
    [ready, win, kind, status, sort, now, only]
  );

  if (state.kind === "loading") {
    return (
      <Shell busy>
        <Masthead />
        <main id="rd-main" className="rd-notice">
          <p className="rd-loading">Reading the runs record…</p>
        </main>
      </Shell>
    );
  }

  if (state.kind === "not-owner") {
    return (
      <Shell>
        <Masthead />
        <Notice title="This page is for the owner">
          <p>
            It shows every run this Mixtape has made, with each visitor’s prompt, so it opens only for the Spotify
            account that runs the service.
          </p>
          <a className="btn-press rd-notice-cta" href="/">
            Back to Mixtape
          </a>
        </Notice>
      </Shell>
    );
  }

  if (state.kind === "unavailable" || !ready || !wave) {
    return (
      <Shell>
        <Masthead />
        <Notice title="The runs record isn’t answering">
          <p>
            This server did not return its runs (<code>/api/runs</code>). It may be an older build, or still starting.
            This page asks again every 10 seconds.
          </p>
          <a className="btn-press rd-notice-cta" href="/">
            Back to Mixtape
          </a>
        </Notice>
      </Shell>
    );
  }

  const { snap, stale, receivedAt } = ready;
  const summary = snap.summary[win][kind];
  const selectedRun = snap.recent.find((r) => r.id === selected) ?? null;
  const updated = ago(Date.now() - receivedAt);

  if (snap.kept.runs === 0) {
    return (
      <Shell>
        <Masthead />
        <main id="rd-main" className="rd-notice">
          <div className="rd-sheet rd-notice-sheet rd-empty">
            <h2 className="rd-notice-title">No runs kept yet</h2>
            <p>
              Every new mixtape and every refine on this server will appear here the moment it starts, and grow while it
              runs. You will see:
            </p>
            <ul className="rd-empty-list">
              <li>
                <strong>The fleet</strong>: the newest 40 runs as rows on one clock: each model call, each Spotify
                search, the final check.
              </li>
              <li>
                <strong>The numbers</strong>: success rate, median and p95 time to a card, and an estimated cost per
                run.
              </li>
              <li>
                <strong>What needs you</strong>: failures by cause, and requests the daily caps turned away.
              </li>
            </ul>
            <p className="rd-dim">
              The last {snap.kept.max} runs are kept, on this server’s disk. Make a mixtape to see the first one.
            </p>
            <a className="btn-press rd-notice-cta" href="/">
              Make a mixtape
            </a>
          </div>
        </main>
      </Shell>
    );
  }

  return (
    <Shell>
      <Masthead>
        <p className="rd-live" role="status" aria-live="polite">
          {summary.running > 0 || snap.summary.all.all.running > 0 ? (
            <span className="rd-live-dot" data-on="true" aria-hidden="true" />
          ) : (
            <span className="rd-live-dot" aria-hidden="true" />
          )}
          <span>
            {snap.summary.all.all.running > 0
              ? `${plural(snap.summary.all.all.running, "run")} in flight`
              : "Nothing running"}
          </span>
          <span className="rd-live-sep" aria-hidden="true">
            ·
          </span>
          <span className={stale ? "rd-stale" : undefined}>
            {stale ? `Not updating (last ${updated})` : `Updated ${updated}`}
          </span>
        </p>
      </Masthead>

      <div className="rd-controls" role="group" aria-label="What to show">
        <div className="rd-seg" role="radiogroup" aria-label="Time window">
          {WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              role="radio"
              aria-checked={win === w}
              className="rd-seg-btn"
              onClick={() => (setWin(w), setFocus(null))}
              title={w === "all" ? `The last ${snap.kept.runs} of up to ${snap.kept.max} runs this server keeps` : undefined}
            >
              {WINDOW_LABEL[w]}
            </button>
          ))}
        </div>
        <div className="rd-seg" role="radiogroup" aria-label="Kind of run">
          {KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              role="radio"
              aria-checked={kind === k.id}
              className="rd-seg-btn"
              onClick={() => (setKind(k.id), setFocus(null))}
            >
              {k.label}
            </button>
          ))}
        </div>
      </div>

      <main id="rd-main" className="rd-main">
        {verdict ? (
          <Attention
            verdict={verdict}
            focus={focusItem?.key ?? null}
            onShow={(key) => {
              setFocus((cur) => (cur === key ? null : key));
              setStatus("all");
            }}
          />
        ) : null}
        <Kpis s={summary} snap={snap} kind={kind} />

        <div className="rd-fleet">
          <Waterfall
            rows={wave.rows}
            matching={wave.matching}
            counts={{
              all: summary.started,
              running: summary.running,
              done: summary.done,
              failed: summary.failed,
              stopped: summary.stopped,
            }}
            status={status}
            onStatus={(st) => (setStatus(st), setFocus(null))}
            focus={focusItem ? { what: focusItem.what, n: focusItem.ids.length } : null}
            onClearFocus={() => setFocus(null)}
            sort={sort}
            onSort={setSort}
            now={now}
            selected={selected}
            onSelect={(id) => setSelected((cur) => (cur === id ? null : id))}
          />
          <RunDetail run={selectedRun} fallback={wave.rows.find((r) => r.status !== "running") ?? wave.rows[0] ?? null} now={now} snap={snap} onClose={() => setSelected(null)} />
        </div>

        <div className="rd-lower">
          <Failures s={summary} now={now} raised={verdict?.kind === "act" ? verdict.items.map((i) => i.key) : []} />
          <Searches s={summary} />
        </div>
      </main>
    </Shell>
  );
}
