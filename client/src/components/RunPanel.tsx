import { type ReactNode, type RefObject, useMemo, useRef } from "react";
import RunStatus from "./RunStatus";
import RunTrace from "./RunTrace";
import SearchList from "./SearchList";
import { type ChatterPool } from "./StudioChatter";
import {
  type Highlight,
  type RunLog,
  formatSeconds,
  phaseTenths,
  provenanceOf,
  searchSentence,
  songName,
  songNumber,
  sourceLine,
  yieldsOf,
} from "../runLog";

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
//   record  beside the card: one tab per take, a summary line, the trace
//           drawn to the take's own total, every search with what it made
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
  stopDisabled?: boolean; // after `done` arrived
  startedAt?: number; // performance.now() origin, live clock
  highlight: Highlight;
  onHighlight: (h: Highlight) => void;
  trackLabel: (key: string) => string | null; // "05 Earth, Wind & Fire — September" in the card's current order, display titles; null if gone
  notice?: ReactNode; // halted: the Notice
  composer?: ReactNode; // halted: the one Composer instance
  actions?: ReactNode; // halted: start over / copy songs
  restored?: boolean; // record with no runs: the restored-card line
  // additions to the published props (2026-11-29):
  saved?: boolean; // record: the card was saved — its take reads "● Saved"
  headingRef?: RefObject<HTMLHeadingElement>; // live: the status headline, focused on run start
  disc?: boolean; // live: the spinning disc beside the headline (off for jam)
}

const takeTotal = (log: RunLog) => formatSeconds(phaseTenths(log).total * 100);
const positions = (ix: number[]) => ix.map((i) => songNumber(i)).join(", ");

// the tab's own words
function tabLabel(log: RunLog, undone: boolean) {
  if (log.status === "running") return `Take ${log.take} · running`;
  if (undone) return `Take ${log.take} · undone`;
  return `Take ${log.take} · ${takeTotal(log)}`;
}

// the one-line summary of a take
export function takeSummary(
  log: RunLog,
  opts: { current: boolean; undone: boolean; saved: boolean; currentTake?: number }
): string {
  const prefix = opts.current ? (opts.saved ? "Saved · " : "On the card · ") : "";
  const t = `Take ${log.take}`;
  if (opts.undone) return `${t} · undone — the card is back on take ${opts.currentTake ?? log.take - 1}`;
  if (log.status === "running") {
    const what = log.kind === "make" ? "being made" : log.ask ? `“${log.ask}”` : "replacing a song";
    return `${t} · ${what} · running`;
  }
  if (log.kind === "make") {
    const n = log.searchCount;
    const parts = [`${t}`, `made in ${takeTotal(log)}`, `${n} ${n === 1 ? "search" : "searches"}`];
    if (log.rounds) parts.push(`${log.rounds} model ${log.rounds === 1 ? "round" : "rounds"}`);
    return prefix + parts.join(" · ");
  }
  if (log.kind === "replace") {
    return `${prefix}${t} · replaced ${positions(log.changed)} · ${takeTotal(log)}`;
  }
  const what = log.changed.length ? `changed ${positions(log.changed)}` : "rewrote the words";
  return `${prefix}${t} · “${log.ask}” · ${what} · ${takeTotal(log)}`;
}

// which write index of `log` a highlight's key is
function indexOfKey(log: RunLog, key: string): number {
  const i = log.trackKeys.indexOf(key);
  if (i !== -1) return i;
  // the wait screen's sleeve rows, which have no card keys yet
  return key.startsWith("#") ? Number(key.slice(1)) : -1;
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

  // a write index → the card's label for it now (record), else the run's own
  const label = (index: number): string | null => {
    if (!log) return null;
    const key = log.trackKeys[index];
    const fromCard = key ? trackLabel(key) : null;
    if (fromCard) return fromCard;
    const w = log.writes.find((x) => x.index === index);
    return w ? `${songNumber(index)} ${songName(w)}` : null;
  };
  const position = (index: number) => label(index)?.slice(0, 2) ?? songNumber(index);

  // what a highlight from elsewhere (a card or sleeve row) lights here
  const linked = useMemo(() => {
    if (!log || highlight?.kind !== "track") return undefined;
    const index = indexOfKey(log, highlight.key);
    const wroteHere = index !== -1 && (log.kind === "make" || log.changed.includes(index)) && log.writes.some((w) => w.index === index);
    if (wroteHere) {
      const src = sourceLine(log, index);
      const w = log.writes.find((x) => x.index === index)!;
      const name = label(index) ?? `${songNumber(index)} ${songName(w)}`;
      const verb = log.kind === "make" ? "written" : "rewritten";
      const tail = src ? ` · ${src.line}` : log.status === "running" ? " · source known when the run finishes" : "";
      return {
        searchIds: src?.searchIds ?? [],
        writeIndex: index,
        readout: [name, `${verb} at ${formatSeconds(w.at)}${tail}`] as [string, string],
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

  // the list rows a card row's search lights
  const litIds = linked?.searchIds ?? [];

  // the tablist: ←/→ moves, Enter/Space selects (a button's own behaviour)
  const kept = runs;
  const onTabKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const tabs = Array.from(tabsRef.current?.querySelectorAll<HTMLButtonElement>("[role=tab]") ?? []);
    const i = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (i === -1) return;
    e.preventDefault();
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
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
        />
      )}
      {section(
        `Searches · ${log.searchCount}`,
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
            onStop={onStop}
            stopDisabled={stopDisabled}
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
  const one = kept.length <= 1;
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
  const summaryOf = (r: RunLog) =>
    takeSummary(r, {
      current: r.take === currentTake,
      undone: undoneTakes.includes(r.take),
      saved,
      currentTake,
    });

  return (
    <div className="run-panel run-panel--record">
      <div className="run-desk">
        <section className="run-section run-section--head">
          <h3 className="run-label">{heading}</h3>
          {!one && (
            <div className="run-tabs" role="tablist" aria-label="Takes" ref={tabsRef} onKeyDown={onTabKey}>
              {kept.map((r) => {
                const selected = r.take === log.take;
                return (
                  <button
                    key={r.take}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    className="run-tab"
                    aria-label={`Show how take ${r.take} was made`}
                    onClick={() => onShowTake?.(r.take)}
                  >
                    {tabLabel(r, undoneTakes.includes(r.take))}
                  </button>
                );
              })}
            </div>
          )}
          <p className="run-summary" title={summaryOf(log)}>
            {log.take === currentTake && <span className="run-dot" aria-hidden />}
            {summaryOf(log)}
          </p>
        </section>
        {traceAndList}
      </div>

      {/* a phone: the same record as text, closed until asked for */}
      <details className="run-record-phone">
        <summary>How it was made</summary>
        {kept.map((r) => (
          <div className="run-record-take" key={r.take}>
            <p className="run-record-summary">{summaryOf(r)}</p>
            {r.status !== "running" && <p className="run-record-line">{searchSentence(r)}</p>}
            {r.searches.length > 0 && (
              <ol className="run-record-searches">
                {r.searches.map((s) => {
                  const made = r.sources ? yieldsOf(r, s.id) : [];
                  const pos = made.map((i) => {
                    const key = r.trackKeys[i];
                    return (key ? trackLabel(key)?.slice(0, 2) : null) ?? songNumber(i);
                  });
                  return (
                    <li key={s.id}>
                      <span className="run-record-q">{s.query}</span>
                      {r.sources && <span className="run-record-y">{pos.length ? `→ ${pos.join(" ")}` : "—"}</span>}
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
