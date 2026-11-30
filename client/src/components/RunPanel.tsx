import { type ReactNode, type RefObject, useId, useMemo, useRef, useState } from "react";
import RunStatus from "./RunStatus";
import { HoodRegion, HoodToggle } from "./UnderTheHood";
import StepList from "./StepList";
import { type ChatterPool } from "./StudioChatter";
import { type Highlight, type RunLog, songName, songNumber } from "../runLog";
import { runSteps, takeLine, visitorSteps } from "../runSteps";
import { takeSummary } from "../plainRun";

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
// On desk all three sit on one kraft "session sheet" (2026-11-30, sheet.css).
// The record's head line is one fixed 44px slot showing, in order: a running
// refine's status (liveSlot), a hovered row's origin, the refine's outcome
// with its undo (outcomeSlot), else the take's summary — so a refine starting
// or landing moves nothing below it. The folder tabs ("Take 1", "Take 2"…)
// are always rendered on desk, a lone one included, for the same reason;
// the phone hides a lone tab.
//
// That is level 1, plain words (plainRun.ts). The owner: "the simple user
// doesn't really care about all of the stats — put them in an 'under the
// hood' feature that opens if needed." Level 2, behind one labelled control
// whose open/closed choice the browser remembers (underTheHood.ts, held in
// App), is the step list (StepList.tsx, runSteps.ts): what the curator did
// that a checker would read, step by step, without times (2026-11-30) — and,
// with two or more takes, the tab that picks whose steps show. Level 3 is
// the owner's /runs page (the times, the cost), linked at the region's foot.
//
// No elapsed clock on the wait, open or closed (2026-11-29, the owner): the
// live line already shows it is working; after the run, the summary line is
// the one total.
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
  onStop?: () => void; // live: shown in the status row (desk). Omit → no Stop here (jam/phone)
  // `done` arrived: the run is over, so Stop is removed (not greyed — S1)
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
  // record: the take whose card was pressed to Spotify (App, from the save
  // itself); its tab alone says "saved" (panel round 6). null → none
  savedTake?: number | null;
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
  // record: a finished refine's outcome and its undo/redo (RefinePanel
  // RefineOutcome), in the same slot until the next thing replaces it
  outcomeSlot?: ReactNode;
  // record (2026-11-30): another take's tab offers "Use take N" when App
  // says it can (refineRun.ts canUseTake), with the same tail as undo's
  canUseTake?: (take: number) => boolean;
  onUseTake?: (take: number) => void;
  useTakeAside?: string;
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
    savedTake = null,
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
    outcomeSlot = null,
    canUseTake,
    onUseTake,
    useTakeAside,
  } = props;
  const regionId = useId();
  const useAsideId = useId();
  // a halted run's sheet opens on its own (2026-11-30, inspector plan item
  // 11): what it got through is what the visitor still has, so it is shown,
  // not folded away. Local to this panel, so the visitor's "How it was made"
  // preference (closed by default) is never changed by a failure; the strip
  // still folds it.
  const [haltOpen, setHaltOpen] = useState(true);
  const open = mode === "halted" ? haltOpen : hoodOpen;
  const setOpen = mode === "halted" ? setHaltOpen : onHoodOpen;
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

  const steps = () =>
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
        nowLine={mode === "live" ? liveLine : null}
      />
    );
  // "6 steps", plain text beside the control (the design brief allows it):
  // the rows the open list shows, so the count and the list agree
  const stepCount = log ? visitorSteps(runSteps(log)).filter((x) => x.n !== null).length : 0;

  // level 2's one control: on a laptop the sheet's full-width strip (the
  // foot of a folded sheet, under the head of an open one; the closed wait's
  // strip moves down as lookups arrive); a phone's record keeps today's toggle
  const toggle = (place: "wait" | "halted" | "record") =>
    onHoodOpen &&
    setOpen && (
      <HoodToggle
        place={place}
        open={open}
        onToggle={setOpen}
        controls={regionId}
        className={(place === "record" ? "hood-toggle--record" : "hood-toggle--desk") + " sheet-strip"}
        count={stepCount > 0 ? `${stepCount} ${stepCount === 1 ? "step" : "steps"}` : null}
      />
    );
  // level 3: the owner's every-run page, at the detail's foot
  const ownerLink = isOwner && (
    <p className="run-all">
      <a href="/runs">All runs</a>
    </p>
  );
  const region = (body: ReactNode) => (
    <HoodRegion open={open} id={regionId}>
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
            // the joke line is a margin note on the sleeve now (panel
            // round 4): the status is the headline and the one real line
            chatter={null}
            onStop={stopDisabled ? undefined : onStop}
            headingRef={headingRef}
            disc={disc}
          />
        )}
        {/* the session sheet: a second paper on the wall, the run's log */}
        <div className="sheet sheet--live">
          {/* no title and no clock, open or closed (owner, 2026-11-30: a
              running clock told the visitor nothing the steps and their
              times do not; after the run the summary line gives the total) */}
          {/* level 1: what it has looked up, the queries only, newest last,
              like someone flipping through records. Open, the step list
              below says it with its figures. Closed, it sits ABOVE the
              strip, which is then the sheet's foot (as on the folded card
              sheet) — under the strip it read as the strip's opened content */}
          {/* before the first search the closed sheet is just the band */}
          {!hoodOpen && lookedUp.length > 0 && (
            <section className="run-plain run-lookups">
              <h4 className="run-lookups-label">Searched Spotify for</h4>
              {/* column-reverse keeps the newest in view as the list grows */}
              <div className={"run-lookups-box" + (lookedUp.length > LOOKUPS_SHOWN ? " is-long" : "")}>
                <ol className="run-lookups-list">
                  {lookedUp.map((q, i) => (
                    <li key={i}>{q}</li>
                  ))}
                </ol>
              </div>
            </section>
          )}
          {toggle("wait")}
          {region(steps())}
        </div>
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
        {/* the kept work's detail, open from the start (item 11): the
            Notice says what happened, this shows what it got through */}
        <div className="sheet sheet--halted">
          {/* no heading here (2026-11-30, blind panel): "What it got
              through" sat directly over the "How it was made" control, two
              headers for one thing; the control names the section */}
          {toggle("halted")}
          {region(steps())}
        </div>
      </div>
    );
  }

  // record
  const one = runs.length <= 1;
  // the take's line: what the picked take did. A hovered card row's origin
  // takes its place, then a running refine's status, then a finished
  // refine's outcome with its undo; two lines tall, so none of them moves
  // anything (the sheet head holds them all; 2026-11-29 the session sheet)
  const lineFor = (l: RunLog | null) => (l ? (takeSummary(l, { undone: undoneTakes.includes(l.take) }) ?? made) : null);
  const head = (l: RunLog | null) => (
    <div className="sheet-head run-plain run-made">
      {liveSlot && (!l || l.status === "running") ? (
        // only on the tab of the take being made: an earlier take's tab keeps its own line
        <div className="run-made-line run-made-line--live">{liveSlot}</div>
      ) : hoverLine ? (
        <p className="run-made-line is-origin" aria-live="off">
          {/* at most two lines, cut at the end (a very long query) */}
          <span className="run-made-text" title={hoverLine}>
            {hoverLine}
          </span>
        </p>
      ) : outcomeSlot && (!l || currentTake === undefined || l.take === currentTake) ? (
        // only on the tab of the take on the card: another take's tab says its own line
        <div className="run-made-line run-made-line--outcome">{outcomeSlot}</div>
      ) : l && l.take !== currentTake && onUseTake && canUseTake?.(l.take) ? (
        // another take's tab (2026-11-30): its own line, cut to one, and the
        // way to put its card back on screen under it, in the same two lines
        <div className="run-made-line run-made-line--use">
          <span className="run-made-text run-made-text--one" title={lineFor(l) ?? undefined}>
            {lineFor(l)}
          </span>
          <span className="run-use">
            <button
              type="button"
              className="btn-ghost btn-ghost--text run-use-take"
              onClick={() => onUseTake(l.take)}
              aria-label={`Use take ${l.take} — put its card back on screen`}
              aria-describedby={useTakeAside ? useAsideId : undefined}
            >
              <span aria-hidden>↶</span> Use take {l.take}
            </button>
            {useTakeAside && (
              <span className="notice-aside run-use-note" id={useAsideId}>
                <span aria-hidden>· </span>
                {useTakeAside}
              </span>
            )}
          </span>
        </div>
      ) : (
        <p className="run-made-line" aria-live="off">
          <span className="run-made-text" title={lineFor(l) ?? undefined}>
            {lineFor(l)}
          </span>
        </p>
      )}
    </div>
  );
  // a restored card with no run data: no line and no control (2026-11-29) —
  // but a refine running on it, or its outcome, still says so in the line
  if (!log)
    return liveSlot || outcomeSlot ? (
      <div className="run-panel run-panel--record">
        <div className="sheet sheet--record">{head(null)}</div>
      </div>
    ) : null;

  return (
    <div className="run-panel run-panel--record">
      <div className="sheet sheet--record has-takes">
        {/* folder tabs on the sheet's top edge, "Take 2"; the full line of
            what the take did is the tab's name for a screen reader. A laptop
            shows the one tab too: the tab row's room is held from the
            first take, so a refine adding "Take 2" moves nothing (a phone
            hides a lone tab, run-panel.css) */}
        <div className={"run-takes" + (one ? " is-single" : "")} role="tablist" aria-label="Takes" ref={tabsRef} onKeyDown={onTabKey}>
          {runs.map((r) => {
            const selected = r.take === log.take;
            // the dot marks the take being made while a refine runs (panel
            // round 5: it stayed on Take 1 while Take 2 ran), else the
            // take on the card
            const runningTake = runs.find((x) => x.status === "running")?.take;
            const onCard = runningTake !== undefined ? r.take === runningTake : r.take === currentTake;
            const line = takeLine(r, { undone: undoneTakes.includes(r.take) });
            // the take that was pressed to Spotify, by its number from the
            // save, not "whichever take is on the card"
            const isSaved = savedTake !== null && r.take === savedTake;
            const where = onCard ? (runningTake !== undefined ? ", being made" : ", on the card") : "";
            return (
              <button
                key={r.take}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className={"run-take" + (undoneTakes.includes(r.take) ? " run-take--undone" : "")}
                aria-label={`Show how it was made: ${line}${where}${isSaved ? ", saved to Spotify" : ""}`}
                onClick={() => onShowTake?.(r.take)}
              >
                <span className={"run-dot" + (onCard ? "" : " run-dot--off")} aria-hidden />
                <span className="run-take-line">Take {r.take}</span>
                {undoneTakes.includes(r.take) && <span className="run-take-undone"> undone</span>}
                {isSaved && <span className="run-take-saved"> saved</span>}
              </button>
            );
          })}
        </div>
        {head(log)}
        {toggle("record")}
        {region(steps())}
      </div>
    </div>
  );
}
