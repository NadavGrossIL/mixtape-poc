import { type ReactNode, type RefObject, useId, useMemo, useRef } from "react";
import RunStatus from "./RunStatus";
import { HoodRegion, HoodToggle } from "./UnderTheHood";
import StepList from "./StepList";
import { type ChatterPool } from "./StudioChatter";
import { type Highlight, type RunLog, songName, songNumber } from "../runLog";
import { takeLine } from "../runSteps";

// The run panel (2026-11-29, design spec §A): the right column is the run,
// observed — live while the curator works, and the record of every take
// beside the finished card. One component in one place: it never
// disappears, it changes mode.
//
//   live    the wait screen: status (headline · Stop, the line of what is
//           happening now, the flavour aside) and "Searched Spotify for"
//   halted  a stopped or failed run that did work: its Notice, the composer
//           (the one instance, moved here by App), start over / copy
//   record  beside the card: one line of how its take was made — or, while
//           a card row is hovered, where that song came from
//
// That is level 1, plain words (plainRun.ts). The owner: "the simple user
// doesn't really care about all of the stats — put them in an 'under the
// hood' feature that opens if needed." Level 2, behind one labelled control
// whose open/closed choice the browser remembers (underTheHood.ts, held in
// App), is the step list (StepList.tsx, runSteps.ts): what the curator did,
// step by step, with each step's time on one shared axis — and, with two or
// more takes, one row per take in words, the tab that picks whose steps
// show. Level 3 is the owner's /runs page, linked at the region's foot.
//
// No elapsed clock on the closed wait (2026-11-29, the owner): the live line
// already shows it is working. The open list's header carries it ("Being
// made · 0:13"); after the run, the summary line and the list's total.
//
// Below 1120px (a phone): live and halted show none of it (GeneratingProgress
// keeps the phone's log lines); the record has the same control and the same
// list, without the bars.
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
  // the three levels (2026-11-29): level 2's open/closed (App's one
  // preference) and level 1's words, made in plainRun.ts by the caller
  hoodOpen?: boolean;
  onHoodOpen?: (open: boolean) => void;
  liveLine?: string; // live: what is happening now
  lookedUp?: string[]; // live: the queries so far
  made?: string | null; // record: the card's take, in one line
  hoverLine?: string | null; // record: a hovered card row's origin, in that line's place
  isOwner?: boolean; // the foot's "All runs →" (level 3)
  // record: a running refine's status (RefinePanel RefineLiveStatus), in the
  // summary line's place while it runs — the old take's line never sits
  // over the new run, and the slot is the same height, so nothing moves
  liveSlot?: ReactNode;
}

// "Searched Spotify for" shows about this many lines, then scrolls (newest in view)
const LOOKUPS_SHOWN = 9;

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
    restored: _restored = false,
    saved = false,
    headingRef,
    disc = true,
    hoodOpen = false,
    onHoodOpen,
    liveLine,
    lookedUp = [],
    made = null,
    hoverLine = null,
    isOwner = false,
    liveSlot = null,
  } = props;
  const regionId = useId();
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
  // the card number a write index sits at now; never anything but two digits
  const position = (index: number) => {
    const p = label(index)?.slice(0, 2);
    return p && /^\d\d$/.test(p) ? p : songNumber(index);
  };

  // what a highlight from elsewhere (a card or sleeve row) lights here: the
  // search it came from and the step that wrote it. Another take's song
  // lights nothing here and never switches the tab (no surprise); the card's
  // summary line says where it came from.
  const linked = useMemo(() => {
    if (!log || highlight?.kind !== "track") return undefined;
    const index = indexOfKey(log, highlight.key);
    if (index === -1 || !log.writes.some((x) => x.index === index)) return undefined;
    if (log.kind !== "make" && !log.changed.includes(index)) return undefined;
    const src = Array.isArray(log.sources) ? log.sources.find((x) => x.index === index) : undefined;
    const searchIds = src?.source === "search" && Array.isArray(src.from) ? src.from : [];
    return { searchIds, writeIndex: index };
  }, [log, highlight]);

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

  const steps = (header: boolean) =>
    log && (
      <StepList
        // `done` arrived and the sleeve still puts its marks down: the check
        // row waits for them rather than state a count ahead of the sleeve
        paced={mode === "live" && stopDisabled}
        log={log}
        startedAt={startedAt ?? null}
        highlight={highlight}
        onHighlight={onHighlight}
        position={position}
        linked={linked}
        header={header}
      />
    );

  // level 2's one control (a laptop's; a phone's record keeps its <details>)
  const toggle = (place: "wait" | "halted" | "record") =>
    onHoodOpen && (
      <HoodToggle place={place} open={hoodOpen} onToggle={onHoodOpen} controls={regionId}
        className={place === "record" ? "hood-toggle--record" : "hood-toggle--desk"}
      />
    );
  // level 3: the owner's every-run page, at the foot of the open detail
  const ownerLink = isOwner && (
    <p className="run-all">
      <a href="/runs">All runs →</a>
    </p>
  );
  const region = (body: ReactNode) => (
    <HoodRegion open={hoodOpen} id={regionId}>
      <div className="run-desk">
        {body}
        {ownerLink}
      </div>
    </HoodRegion>
  );

  if (mode === "live") {
    return (
      <div className={"run-panel run-panel--live" + (hoodOpen ? " is-hood-open" : "")}>
        {status && log && (
          <RunStatus
            variant="panel"
            headline={status.headline}
            counts={status.counts}
            // the plain line in the counts' place, open or closed: the open
            // list below has the figures (2026-11-29: "model call 3" is
            // builder words)
            live={liveLine}
            startedAt={startedAt ?? null}
            skew={log.skew}
            frozenTotalMs={log.totalMs}
            // the joke line goes once the run is done: it never shares a
            // frame with the card landing
            chatter={stopDisabled ? null : status.chatter}
            onStop={stopDisabled ? undefined : onStop}
            headingRef={headingRef}
            disc={disc}
          />
        )}
        {/* level 1: what it has looked up, as plain words — the queries
            only, newest last, like someone flipping through records. Open,
            the full search table below says it with its figures. */}
        {!hoodOpen && (
          <section className="run-plain run-lookups">
            <h3 className="run-lookups-label">Searched Spotify for</h3>
            {lookedUp.length ? (
              // column-reverse keeps the newest in view as the list grows
              <div className={"run-lookups-box" + (lookedUp.length > LOOKUPS_SHOWN ? " is-long" : "")}>
                <ol className="run-lookups-list">
                  {lookedUp.map((q, i) => (
                    <li key={i}>{q}</li>
                  ))}
                </ol>
              </div>
            ) : (
              <p className="run-lookups-none">Nothing yet: searches will show here</p>
            )}
          </section>
        )}
        {toggle("wait")}
        {region(steps(true))}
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
        {/* the kept work's detail, never opened for the visitor: the Notice
            says what happened, this offers what it got through */}
        {toggle("halted")}
        {region(steps(false))}
      </div>
    );
  }

  // record
  const one = runs.length <= 1;
  // a restored card with no run data: no line and no control (2026-11-29) —
  // but a refine running on it still says so, in the same slot
  if (!log)
    return liveSlot ? (
      <div className="run-panel run-panel--record">
        <div className="run-plain run-made">
          <div className="run-made-line run-made-line--live">{liveSlot}</div>
        </div>
      </div>
    ) : null;

  return (
    <div className="run-panel run-panel--record">
      {/* level 1: the card's take in one line, with the control under it.
          A hovered card row puts where its song came from in the same slot
          (two lines tall, so neither moves anything); not announced — the
          row's own description carries it for a screen reader. */}
      <div className="run-plain run-made">
        {liveSlot ? (
          <div className="run-made-line run-made-line--live">{liveSlot}</div>
        ) : (
          <p className={"run-made-line" + (hoverLine ? " is-origin" : "")} aria-live="off">
            {/* at most two lines, cut at the end (a very long query) */}
            <span className="run-made-text" title={hoverLine ?? made ?? undefined}>
              {hoverLine ?? made}
            </span>
          </p>
        )}
        {toggle("record")}
      </div>
      {region(
        <>
          {!one && (
            // one row per take, in words; the row is the tab that shows its steps
            <div className="run-takes" role="tablist" aria-label="Takes" ref={tabsRef} onKeyDown={onTabKey}>
              {runs.map((r) => {
                const selected = r.take === log.take;
                const onCard = r.take === currentTake;
                const line = takeLine(r, { undone: undoneTakes.includes(r.take) });
                return (
                  <button
                    key={r.take}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    className={"run-take" + (undoneTakes.includes(r.take) ? " run-take--undone" : "")}
                    aria-label={`Show how it was made: ${line}${onCard ? (saved ? ", saved" : ", on the card") : ""}`}
                    onClick={() => onShowTake?.(r.take)}
                  >
                    <span className={"run-dot" + (onCard ? "" : " run-dot--off")} aria-hidden />
                    <span className="run-take-line">{line}</span>
                  </button>
                );
              })}
            </div>
          )}
          {steps(false)}
        </>
      )}
    </div>
  );
}
