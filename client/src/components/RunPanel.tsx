import { type ReactNode, type RefObject, useMemo, useRef, useState } from "react";
import RunStatus from "./RunStatus";
import RunTrace from "./RunTrace";
import SearchList from "./SearchList";
import { type ChatterPool } from "./StudioChatter";
import {
  type Highlight,
  type RunLog,
  formatAt,
  provenanceOf,
  searchSentence,
  searchesHeading,
  songName,
  songNumber,
  sourceLine,
  takeRows,
  takeSummary,
  yieldText,
} from "../runLog";

export { takeSummary };

// The run panel (2026-11-29, design spec §A): the right column is the run,
// observed — live while the curator works, and the record of every take
// beside the finished card. One component in one place with one chart: it
// never disappears, it changes mode.
//
//   live    the wait screen: status (headline · clock · STOP, counts, the
//           flavour aside), the timeline drawn live, every search
//   halted  a stopped or failed run that did work: its Notice, the composer
//           (the one instance, moved here by App), start over / copy, then
//           the frozen trace and every search — the work stays on screen
//   record  beside the card: with two or more takes one row per take on a
//           shared scale (T9: compare them at a glance; the row is the tab),
//           a summary line, the trace drawn to the take's own total, every
//           search with what it made
//
// The chart, its legend and its readout have one height in every mode and
// take (T8), so the panel never changes shape around them.
//
// Below 1120px (a phone) only the parts that fit one column render: live and
// halted show nothing of the chart (GeneratingProgress keeps the phone's log
// lines); record is a closed <details> "How it was made" with each take's
// summary and searches as text.
export interface RunPanelProps {
  mode: "live" | "halted" | "record";
  runs: RunLog[]; // live/halted: [gen.run]; record: every kept take, oldest first
  shownTake: number; // which take's trace is drawn
  onShowTake?: (take: number) => void;
  currentTake?: number; // record: the take on the card now
  undoneTakes?: number[]; // record
  status?: { headline: string; counts: string; chatter: ChatterPool | null }; // live only
  onStop?: () => void; // live: shown in the status row (desk). Omit → no STOP here (jam/phone)
  // `done` arrived: the run is over, so STOP is removed (not greyed — S1)
  stopDisabled?: boolean;
  startedAt?: number; // performance.now() origin, live clock
  highlight: Highlight;
  onHighlight: (h: Highlight) => void;
  trackLabel: (key: string) => string | null; // "05 Earth, Wind & Fire — September" in the card's current order, display titles; null if gone
  notice?: ReactNode; // halted: the Notice
  composer?: ReactNode; // halted: the one Composer instance
  actions?: ReactNode; // halted: start over / copy songs
  restored?: boolean; // record with no runs: the restored-card line
  // additions to the published props (2026-11-29):
  saved?: boolean; // record: the card was saved — its take reads "Saved"
  headingRef?: RefObject<HTMLHeadingElement>; // live: the status headline, focused on run start
  disc?: boolean; // live: the spinning disc beside the headline (off for jam)
}

// which write index of `log` a highlight's key is
function indexOfKey(log: RunLog, key: string): number {
  const i = log.trackKeys.indexOf(key);
  if (i !== -1) return i;
  // the wait screen's sleeve rows, which have no card keys yet
  if (!key.startsWith("#")) return -1;
  const n = Number(key.slice(1));
  return Number.isInteger(n) && n >= 0 ? n : -1;
}

export default function RunPanel(props: RunPanelProps) {
  const {
    mode,
    runs,
    shownTake,
    onShowTake,
    currentTake,
    undoneTakes = [],
    status,
    onStop,
    stopDisabled = false,
    startedAt,
    highlight,
    onHighlight,
    trackLabel,
    notice,
    composer,
    actions,
    restored = false,
    saved = false,
    headingRef,
    disc = true,
  } = props;
  const log = runs.find((r) => r.take === shownTake) ?? runs[runs.length - 1] ?? null;
  const tabsRef = useRef<HTMLDivElement | null>(null);
  // searches the chart's pointed event lights (a model call's, a bundle's)
  const [chartLit, setChartLit] = useState<number[]>([]);

  // a write index → the card's label for it now (record), else the run's own
  const label = (index: number): string | null => {
    if (!log) return null;
    const key = log.trackKeys[index];
    const fromCard = key ? trackLabel(key) : null;
    if (fromCard) return fromCard;
    const w = log.writes.find((x) => x.index === index);
    return w ? `${songNumber(index)} ${songName(w)}` : null;
  };
  // the card number a write index sits at now; never anything but two digits
  const position = (index: number) => {
    const p = label(index)?.slice(0, 2);
    return p && /^\d\d$/.test(p) ? p : songNumber(index);
  };

  // what a highlight from elsewhere (a card or sleeve row) lights here
  const linked = useMemo(() => {
    if (!log || highlight?.kind !== "track") return undefined;
    const index = indexOfKey(log, highlight.key);
    const w = index === -1 ? undefined : log.writes.find((x) => x.index === index);
    const wroteHere = !!w && (log.kind === "make" || log.changed.includes(index));
    if (wroteHere && w) {
      const src = sourceLine(log, index);
      const name = label(index) ?? `${songNumber(index)} ${songName(w)}`;
      const verb = log.kind === "make" ? "written" : "rewritten";
      const tail = src
        ? ` · ${src.line}`
        : log.status === "running"
          ? " · where it came from is known when the run finishes"
          : "";
      return {
        searchIds: src?.searchIds ?? [],
        writeIndex: index,
        readout: [name, `${verb} at ${formatAt(w.at)}${tail}`] as [string, string],
      };
    }
    // another take wrote it: say where it came from, outline nothing, and
    // never switch the tab (no surprise)
    const p = provenanceOf(runs, highlight.key, "");
    const name = trackLabel(highlight.key);
    if (!p || !name) return undefined;
    return {
      searchIds: [],
      writeIndex: null,
      readout: [name, `Take ${p.take} · ${p.line}`] as [string, string],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log, highlight, runs, trackLabel]);

  // the list rows lit: a card row's searches, or the chart's pointed call
  const litIds = [...(linked?.searchIds ?? []), ...chartLit];

  // the tablist: ←/→ moves, Enter/Space selects (a button's own behaviour)
  const onTabKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const tabs = Array.from(tabsRef.current?.querySelectorAll<HTMLButtonElement>("[role=tab]") ?? []);
    const i = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (i === -1) return;
    e.preventDefault();
    const fwd = e.key === "ArrowRight" || e.key === "ArrowDown";
    const next = tabs[(i + (fwd ? 1 : tabs.length - 1)) % tabs.length];
    next?.focus();
  };

  const section = (labelText: string, body: ReactNode, extra?: string) => (
    <section className={"run-section" + (extra ? ` ${extra}` : "")}>
      <h3 className="run-label">{labelText}</h3>
      {body}
    </section>
  );

  const traceAndList = log && (
    <>
      {section(
        "Timeline",
        <RunTrace
          log={log}
          live={mode === "live" || log.status === "running"}
          startedAt={startedAt ?? null}
          finishing={mode === "live" && stopDisabled}
          highlight={highlight}
          onHighlight={onHighlight}
          label={label}
          linked={linked}
          onLitSearches={setChartLit}
        />
      )}
      {section(
        searchesHeading(log),
        <SearchList
          log={log}
          mode={mode === "record" ? "record" : mode === "halted" ? "halted" : "live"}
          highlight={highlight}
          onHighlight={onHighlight}
          position={position}
          label={label}
          litIds={litIds}
        />
      )}
    </>
  );

  if (mode === "live") {
    return (
      <div className="run-panel run-panel--live">
        {status && log && (
          <RunStatus
            variant="panel"
            headline={status.headline}
            counts={status.counts}
            startedAt={startedAt ?? null}
            skew={log.skew}
            frozenTotalMs={log.totalMs}
            chatter={status.chatter}
            onStop={stopDisabled ? undefined : onStop}
            headingRef={headingRef}
            disc={disc}
          />
        )}
        <div className="run-desk">{traceAndList}</div>
      </div>
    );
  }

  if (mode === "halted") {
    return (
      <div className="run-panel run-panel--halted">
        <div className="run-halt">
          {notice}
          {composer}
          {actions && <div className="run-actions">{actions}</div>}
        </div>
        <div className="run-desk">{traceAndList}</div>
      </div>
    );
  }

  // record
  const one = runs.length <= 1;
  const heading = one ? "How it was made" : "How each take was made";
  if (!log) {
    return (
      <div className="run-panel run-panel--record">
        <section className="run-section">
          <h3 className="run-label">{heading}</h3>
          <p className="run-summary">
            {restored ? "No run record for this card — it came back from an earlier visit." : "No run record for this card."}
          </p>
        </section>
      </div>
    );
  }
  const summaryOf = (r: RunLog, rows = false) =>
    takeSummary(r, {
      current: r.take === currentTake,
      undone: undoneTakes.includes(r.take),
      saved,
      currentTake,
      rows,
    });
  const rows = takeRows(runs, undoneTakes);

  return (
    <div className="run-panel run-panel--record">
      <div className="run-desk">
        <section className="run-section run-section--head">
          <h3 className="run-label">{heading}</h3>
          {!one && (
            <div className="run-takes" role="tablist" aria-label="Takes" ref={tabsRef} onKeyDown={onTabKey}>
              {rows.map((row) => {
                const r = runs.find((x) => x.take === row.take)!;
                const selected = row.take === log.take;
                const onCard = row.take === currentTake;
                return (
                  <button
                    key={row.take}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    className={"run-take" + (undoneTakes.includes(row.take) ? " run-take--undone" : "")}
                    aria-label={`Show how take ${row.take} was made: ${summaryOf(r)}`}
                    onClick={() => onShowTake?.(row.take)}
                  >
                    <span className="run-take-name">
                      {onCard ? <span className="run-dot" aria-hidden /> : <span className="run-dot run-dot--off" aria-hidden />}
                      Take {row.take}
                    </span>
                    <span className="run-take-bar" aria-hidden>
                      <span className="run-take-len" style={{ width: `${row.frac * 100}%` }} />
                      {row.calls.map((c, i) => (
                        <span
                          key={i}
                          className={"run-take-call" + (c.writes ? " run-take-call--write" : "")}
                          style={{ left: `${c.a * 100}%`, width: `${Math.max(0.6, (c.b - c.a) * 100)}%` }}
                        />
                      ))}
                    </span>
                    <span className="run-take-total">{row.total}</span>
                    <span className="run-take-what">{row.what}</span>
                  </button>
                );
              })}
            </div>
          )}
          <p className="run-summary" title={summaryOf(log, !one)}>
            {one && log.take === currentTake && <span className="run-dot" aria-hidden />}
            {summaryOf(log, !one)}
          </p>
        </section>
        {traceAndList}
      </div>

      {/* a phone: the same record as text, closed until asked for */}
      <details className="run-record-phone">
        <summary>How it was made</summary>
        {runs.map((r) => (
          <div className="run-record-take" key={r.take}>
            <p className="run-record-summary">{summaryOf(r)}</p>
            {r.status !== "running" && <p className="run-record-line">{searchSentence(r)}</p>}
            {r.searches.length > 0 && (
              <ol className="run-record-searches">
                {r.searches.map((s) => {
                  const pos = (i: number) => {
                    const key = r.trackKeys[i];
                    const p = key ? trackLabel(key)?.slice(0, 2) : null;
                    return p && /^\d\d$/.test(p) ? p : songNumber(i);
                  };
                  return (
                    <li key={s.id}>
                      <span className="run-record-q">{s.query || `search ${s.id}`}</span>
                      <span className="run-record-y">{yieldText(r, s, pos)}</span>
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        ))}
      </details>
    </div>
  );
}
