import { useEffect, useReducer, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { type MixCard } from "./types";
import { accentInkFor, cardTrackLabel, refinedLine, refinesBehind, reorderTracks, trackId, tracedKeys, verifiedCount } from "./card";
import { SHOW_LOGS } from "./debug";
import { loadCurrentCard, saveCurrentCard } from "./currentCard";
import { canUseTake, nextTake, takesIdle, takesRun } from "./refineRun";
import { UNVERIFIED_CLAUSE, provenanceOf, type Highlight } from "./runLog";
import { SHARE_LINK_BY_HAND, START_OVER_CONFIRM, undoAside } from "./messages";
import { madeLine, songOrigin } from "./plainRun";
import { readHoodOpen, writeHoodOpen } from "./underTheHood";

// a getter, not a value: reading `window.sessionStorage` itself can throw
// (blocked storage); currentCard.ts catches that
const tabStorage = () => window.sessionStorage;
// the run panel's "under the hood" choice lasts across visits on this browser
const browserStorage = () => window.localStorage;
import { startAnalytics } from "./analytics";
import useSession from "./hooks/useSession";
import useLatestShelf from "./hooks/useLatestShelf";
import useRecentMixtapes from "./hooks/useRecentMixtapes";
import usePageView from "./hooks/usePageView";
import useSeedPicker from "./hooks/useSeedPicker";
import useSave from "./hooks/useSave";
import useGeneration from "./hooks/useGeneration";
import useRefine from "./hooks/useRefine";
import useUnsavedCardGuard from "./hooks/useUnsavedCardGuard";
import useShareSet from "./hooks/useShareSet";
import SiteHeader from "./components/SiteHeader";
import Composer from "./components/Composer";
import Notice from "./components/Notice";
import SeedPanel from "./components/SeedPanel";
import RecentMixtapes from "./components/RecentMixtapes";
import SampleCard from "./components/SampleCard";
import LatestShelf from "./components/LatestShelf";
import ExamplePrompts from "./components/ExamplePrompts";
import HomeNotes from "./components/HomeNotes";
import GeneratingProgress from "./components/GeneratingProgress";
import MixtapeCard from "./components/MixtapeCard";
import RefinePanel, { RefineLiveStatus, RefineOutcome } from "./components/RefinePanel";
import SaveDock from "./components/SaveDock";
import PressedPanel from "./components/PressedPanel";
import ShareButton from "./components/ShareButton";
import LogConsole from "./components/LogConsole";
import RunPanel from "./components/RunPanel";
import { HoodOpenContext } from "./components/UnderTheHood";

// The one screen, as a composition root: it owns what several concerns
// share (the prompt and its hint, the card, the live region, the prompt's
// focus, the takes behind the card and the run panel's highlight), calls one
// hook per concern and wires them together, and lays out the four screens.
// Each run's state and request live in its hook (hooks/), each surface in
// its component (components/), and the decisions worth unit-testing in pure
// modules beside this file (card.ts, seed.ts, the *Run.ts reducers…).
//
// The screen (2026-11-29, design spec §0.1), read from exactly these:
//   card    a card is on screen
//   wait    a mixtape is being made
//   halted  a run stopped or failed after doing work: its partial work
//           stays on screen with a notice and the composer, never home
//   home    otherwise (a run that ended before any work leaves its notice
//           under the composer)
//
// Hooks return plain functions rebuilt every render, with no
// useCallback/useMemo: a click acts on the state of the render it was
// clicked in (refine sends that card, a save records against that list).
export default function App() {
  // first, in this order: their mount requests go auth, then latest, then view
  const { loggedIn, isOwner, jamMode } = useSession();
  const latest = useLatestShelf();
  const recent = useRecentMixtapes();
  usePageView();
  // analytics waits for /auth/status so the owner is never counted
  useEffect(() => {
    if (loggedIn !== null) startAnalytics({ owner: isOwner });
  }, [loggedIn, isOwner]);
  // a guest has daily allowances; the owner has none, so the lines that say
  // what counts toward today's would be noise for them
  const limited = !isOwner;

  // shared by several concerns below, so owned here: the prompt is typed
  // or picked from the chips; the card is made, refined,
  // reordered and cleared; the hint and the live region are written by
  // almost everything
  const [prompt, setPrompt] = useState("");
  // The card on screen survives Back and a reload in this tab
  // (currentCard.ts): read once here, written by the effect below.
  const [restored] = useState(() => loadCurrentCard(tabStorage));
  const [card, setCard] = useState<MixCard | null>(restored?.card ?? null);
  // The takes behind the card (refineRun.ts): every run that put a card on
  // screen, which one is on it now, which were undone. Beside the card,
  // never on it — the card is sent back to the model on a refine.
  const [takes, dispatchTakes] = useReducer(takesRun, restored?.takes ?? takesIdle);
  // the run panel's linked hover across the two columns (spec §B): a card
  // row lights its search, a search lights the rows it produced
  const [highlight, setHighlight] = useState<Highlight>(null);
  // the record tab the visitor picked; null → the take on the card
  const [shownChoice, setShownChoice] = useState<number | null>(null);
  // The run panel's detail, "under the hood" (2026-11-29): closed by
  // default, remembered per browser, one choice for the wait and the card
  // alike — open it once and it stays open (underTheHood.ts).
  const [hoodOpen, setHoodOpenState] = useState(() => readHoodOpen(browserStorage));
  const setHoodOpen = (open: boolean) => {
    setHoodOpenState(open);
    writeHoodOpen(browserStorage, open);
  };
  const [inputHint, setInputHint] = useState<string | null>(null);
  const [announce, setAnnounce] = useState(""); // screen-reader milestones
  // the composer's Mixtape · Jam toggle (shown only when the server offers
  // jam mode). It shapes the NEXT generate only: a card on screen keeps its
  // own mode, and that is what its rows and its refines follow.
  const [jam, setJam] = useState(false);

  // the prompt box, focused by the seed picker, the chips, an
  // empty generate and "make another one"
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const focusPrompt = () => inputRef.current?.focus();
  const seedEntryRef = useRef<HTMLButtonElement | null>(null);

  const seed = useSeedPicker({
    loggedIn,
    announce: setAnnounce,
    setHint: setInputHint,
    focusPrompt,
  });

  // pressing the card to Spotify; a press is remembered on this browser
  // ("your mixtapes") and the shelf is re-read
  const save = useSave({
    card,
    // the take on the card when Save is pressed: the record marks it "saved"
    take: takes.current,
    announce: setAnnounce,
    onSaved: ({ title, url }) => {
      recent.record({ title, url, pressedAt: Date.now() });
      latest.reload();
    },
    initialPlaylistUrl: restored?.playlistUrl ?? null,
    initialSavedToLibrary: restored?.savedToLibrary ?? false,
    // a pressed card can't change after its save, so a restored one's
    // current take is the one that was pressed
    initialSavedTake: restored?.playlistUrl ? (restored.takes?.current ?? null) : null,
  });

  // keep this tab's copy of the card current: every change, the save that
  // pressed it, its takes, and null when the card goes
  useEffect(() => {
    saveCurrentCard(
      tabStorage,
      card ? { card, playlistUrl: save.playlistUrl, savedToLibrary: save.savedToLibrary, takes } : null
    );
  }, [card, save.playlistUrl, save.savedToLibrary, takes]);

  // making a mixtape. Called before useRefine, whose guard needs
  // gen.loading; onStart reaches clearDraft (below), which needs refine.
  // That is safe: onStart only runs on a click, after this render has
  // declared both.
  const gen = useGeneration({
    prompt,
    seed: seed.armed,
    mode: jamMode && jam ? "jam" : "mix",
    announce: setAnnounce,
    setHint: setInputHint,
    focusPrompt,
    onStart: () => clearDraft(),
    onCard: (doneCard) => {
      setCard(doneCard);
      // The card records the seed (card.seed, printed on the sleeve); the
      // armed seed must not silently ride along into the next generation.
      // A failed run keeps it, so "try the same prompt again" stays true.
      seed.clearAfterRun();
    },
    onSeedNamed: (name) => seed.nameFromServer(name),
    limited,
  });

  // Take 1 is the generate run that made the card, read by reference as it
  // stands: its end, total and keys can land after the card does. Only
  // while a card is up — after "+ New mixtape" the last run stays in the
  // hook but is nobody's take. Recorded during render when a new run object
  // shows up (the halt reset's pattern below), not in an effect that paints
  // the take tabs one frame without it.
  const [takenRun, setTakenRun] = useState(gen.run);
  if (card && gen.run !== takenRun && gen.run?.kind === "make" && gen.run.status === "done") {
    setTakenRun(gen.run);
    dispatchTakes({ type: "make", run: gen.run, card });
  }

  // the mode the last generate run was started in (2026-11-29, panel round
  // 3 R4): the wait and halted screens follow the run, not the toggle — a
  // toggle flipped afterwards re-skinned a halted run as the other mode.
  // Read off what the run sent (useGeneration's `submitted`), not kept as a
  // second copy in state.
  const runJam = gen.submitted?.mode === "jam";

  // a halted run's TRY AGAIN retries it as it was: the toggle is not on that
  // screen (R4), so it is put back to the run's own mode. Set during render
  // when a new halt lands (HoodRegion's pattern), not in an effect that
  // paints the halted screen once with the wrong mode first.
  const [haltSeen, setHaltSeen] = useState(gen.halted);
  if (gen.halted !== haltSeen) {
    setHaltSeen(gen.halted);
    if (gen.halted) setJam(runJam);
  }

  // refine and swap; blocked while a mixtape is being made or saved
  const refine = useRefine({
    card,
    blocked: gen.loading || save.saving,
    announce: setAnnounce,
    onCard: setCard,
    onTake: (e) => {
      if (e.type === "refined")
        dispatchTakes({ type: "refined", run: e.run, parent: e.parent, before: e.before, after: e.after });
      else if (e.type === "undone") dispatchTakes({ type: "undone", take: e.take, backTo: e.backTo });
      else dispatchTakes({ type: "redone", take: e.take });
    },
    take: nextTake(takes),
    currentTake: takes.current,
    limited,
  });


  // the record's tab follows the card: a new take, an undo or a running
  // refine shows that take again, whatever was picked before. Reset during
  // render when either changes, not in an effect that would paint the old
  // pick for a frame.
  const [choiceFor, setChoiceFor] = useState({ take: takes.current, adjusting: refine.adjusting });
  if (choiceFor.take !== takes.current || choiceFor.adjusting !== refine.adjusting) {
    setChoiceFor({ take: takes.current, adjusting: refine.adjusting });
    setShownChoice(null);
  }

  // "Use take N" on another take's tab (refineRun.ts canUseTake says which
  // takes the server still knows): that take's card, the very object, goes
  // back on screen and the dot moves with it. Nothing is called or counted;
  // the record's tab then follows the card, as after an undo.
  const takeUsable = (n: number) =>
    Boolean(card) && !save.playlistUrl && !save.saving && !refine.adjusting && !gen.loading && canUseTake(takes, n);
  const putTakeBack = (n: number) => {
    const back = takes.cards[n];
    if (!card || !back || !takeUsable(n)) return;
    setCard(back);
    dispatchTakes({ type: "used", take: n, leaving: card });
    refine.leave();
    setHighlight(null);
    setAnnounce(`Back to take ${n}.`);
  };

  // a jam set's other way out: its page, without a Spotify save
  const shareSet = useShareSet({ card, announce: setAnnounce });

  // a card on screen that no playlist was pressed from: leaving asks first
  // (useUnsavedCardGuard), and so does "make another one"
  const unsavedCard = Boolean(card) && !save.playlistUrl;
  useUnsavedCardGuard(unsavedCard);

  // The last card and everything hanging off it: its save, its refine, its
  // takes and the panel's highlight. A new run's start and "make another
  // one" both clear it. Nulling the card in the same batch as a run's start
  // is what keeps `loading ⇒ !card` (and a refine needs a card, so
  // `adjusting ⇒ card`).
  const clearDraft = () => {
    setCard(null);
    save.reset();
    refine.reset();
    shareSet.reset();
    dispatchTakes({ type: "reset" });
    setHighlight(null);
    setShownChoice(null);
  };

  // the composer's MAKE THE MIXTAPE; not while a refine is in flight (the
  // run's own "already loading" guard is in useGeneration)
  const onGenerate = (p?: string) => {
    if (refine.adjusting) return;
    gen.generate(p);
  };

  // "make another one" / "+ New mixtape": asks first if the card was never
  // pressed
  const startOver = () => {
    if (unsavedCard && !window.confirm(START_OVER_CONFIRM)) return;
    clearDraft();
    focusPrompt();
  };

  // the halted screen's "Start over": the notice and the kept work go, and
  // so does the prompt — home, empty. The composer remounts in its home
  // place, so focus waits a frame for its box.
  const startOverFromHalt = () => {
    gen.dismiss();
    setPrompt("");
    setInputHint(null);
    requestAnimationFrame(focusPrompt);
  };

  // a chip or the sample's "use this prompt": fills the box, stays editable
  const pickPrompt = (p: string) => {
    setPrompt(p);
    setInputHint(null);
    focusPrompt();
  };

  // reorder is a pure client-side edit; the save flow reads card.tracks in
  // order, so the pressed playlist follows whatever order is on the card
  const editable = Boolean(card) && !save.playlistUrl && !save.saving;

  // the card with a dragged row dropped somewhere else (TrackList's ids)
  const reorderCard = (activeId: string, overId: string) =>
    setCard((c) => {
      if (!c) return c; // unreachable: a drag can only start on a rendered card
      return reorderTracks(c, activeId, overId);
    });

  const screen = card ? "card" : gen.loading ? "wait" : gen.halted ? "halted" : "home";

  // TRY AGAIN on the halted screen (2026-11-29, panel round 3 R3): the
  // composer moves out of the halted panel as the wait starts, so the button
  // that had focus is gone and focus fell to <body>. GeneratingProgress puts
  // focus on the status headline once per run (its effect is keyed on the
  // run's clock origin; a laptop's mixtape). Where that effect doesn't (a
  // jam run, a phone), focus goes to STOP, which is the composer's own
  // button there.
  const lastScreen = useRef(screen);
  useEffect(() => {
    const from = lastScreen.current;
    lastScreen.current = screen;
    if (from !== "halted" || screen !== "wait") return;
    requestAnimationFrame(() => {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (!lost) return;
      const stop = inputRef.current?.closest(".composer")?.querySelector<HTMLButtonElement>(".btn-press");
      if (stop && stop.offsetParent !== null) stop.focus();
    });
  }, [screen]);

  // The one Composer instance (spec §C.3): on home and (hidden on a laptop)
  // during the wait in its own place; moved into the run panel on the
  // halted screen, prefilled with what was sent, where it reads TRY AGAIN
  // until the text or the seed changes. Moving it remounts it, so there it
  // doesn't take focus: the Notice has it.
  const asked = gen.submitted;
  const unchanged =
    asked !== null && prompt.trim() === asked.prompt.trim() && (seed.armed?.name ?? null) === (asked.seed ?? null);
  const composer = (
    <Composer
      prompt={prompt}
      onPromptChange={(value) => {
        setPrompt(value);
        if (inputHint) setInputHint(null);
      }}
      onSubmit={() => onGenerate()}
      onStop={gen.stop}
      loading={gen.loading}
      seed={seed.armed}
      onClearSeed={seed.clear}
      showSeedEntry={!gen.loading && seed.canOffer}
      seedOpen={seed.open}
      onToggleSeed={seed.toggle}
      inputRef={inputRef}
      seedEntryRef={seedEntryRef}
      // not on the halted screen (R4): TRY AGAIN retries the run in its own
      // mode; another mode is "Start over"
      jamOffered={jamMode && screen !== "halted"}
      jam={jam}
      onJamChange={setJam}
      submitLabel={screen === "halted" && unchanged ? "TRY AGAIN" : undefined}
      // only home's composer takes focus on mount: the halted panel's would
      // pull it off the Notice, and the wait's (hidden on a laptop) would
      // drop it on a box nobody can see (R3)
      autoFocus={screen === "home" ? undefined : false}
    />
  );
  const hint = inputHint && (
    <div className="input-hint" role="alert">
      {inputHint}
    </div>
  );

  // the takes on the record panel: every kept take, and the refine in
  // flight as its own running tab
  const recordRuns = refine.run ? [...takes.runs, refine.run] : takes.runs;
  // a click wins over the running take (2026-11-29): `refine.run` stays up
  // about a second after the run ends while the card finishes, and pinning
  // the tab to it then made a take's tab or row do nothing. A run's start
  // still clears the pick (the reset above), so a new run shows itself.
  const shownTake = shownChoice ?? (refine.run ? refine.run.take : takes.current);
  const traced = tracedKeys(recordRuns, highlight);
  const refined = refinedLine(refinesBehind(takes.runs, takes.current, takes.parents));
  // a card row's hidden description; the row adds what "unverified" means
  // itself, so the line's own unverified clause would say it twice
  const rowProvenance = (key: string, artist: string) => {
    const line = provenanceOf(takes.runs, key, artist)?.line ?? null;
    return line?.endsWith(UNVERIFIED_CLAUSE) ? line.slice(0, -UNVERIFIED_CLAUSE.length) : line;
  };
  // level 1 beside the card (plainRun.ts): the take on the card in one line.
  // A hover no longer swaps it for the song's origin (2026-11-30, inspector
  // plan item 2): that line sits under each row while "How it was made" is
  // open, and the hover only lights the row's search and chip.
  const numbered = takes.runs.length > 1;
  // never "Take 2 made in…": the take tab and the refine's outcome already
  // say which take it is (2026-11-29 deletion pass)
  const made = madeLine(
    takes.runs.find((r) => r.take === takes.current),
    { numbered: false }
  );
  // each card row's source line, shown only while "How it was made" is open
  // (inspector plan item 1); closed, the card stays as quiet as it was. Built
  // either way: the row keeps the line folded (HoodOpenContext) so it can
  // unfold in step with the sheet's region instead of popping in
  const rowSource =
    card
      ? (key: string) =>
          songOrigin(takes.runs, key, card.tracks.find((t) => trackId(t) === key) ?? null, {
            numbered,
            currentTake: takes.current,
          })
      : undefined;
  // a card row's hover or focus lights its search; leaving clears it
  // flushSync (2026-11-29): a pointer enter is a "continuous" event, so React
  // rendered the highlight a frame late (~12ms, measured); the linked hover
  // must land in the next frame
  const onRowTrace = (key: string | null) => flushSync(() => setHighlight(key ? { kind: "track", key } : null));

  return (
    // data-screen: which of the four screens is up (spec §0.1). data-busy
    // stays on the wait screen so the existing selectors keep working.
    <HoodOpenContext.Provider value={hoodOpen}>
    <div className="app" data-screen={screen} data-busy={screen === "wait" ? "" : undefined}>
      {/* screen-reader milestones: one line per stage, never per token */}
      <div className="vh" role="status" aria-live="polite">
        {announce}
      </div>

      <SiteHeader compact={screen === "card"} />

      <main className="main-col">
        {loggedIn === null && !card && <div className="checking">checking the deck…</div>}

        {/* no login gate: anyone past the door can make a mixtape. A
            connected Spotify (the allowlisted few) only adds the shelf picker
            and the 0-tap save; everyone else keeps the playlist with one
            tap in Spotify. */}
        {loggedIn !== null && (screen === "home" || screen === "wait") && (
          <>
            {/* the composer card — one bounded surface for everything that
                composes the request: docked seed token, prompt, seed trigger,
                submit. While a card is on the table it unmounts: one live
                text input on screen, ever. */}
            {composer}
            {hint}
            {/* a run that ended before any work: its notice right under the
                button that started it, in the one message style. With
                focusKey it scrolls itself into view and takes focus. */}
            {screen === "home" && gen.error && <Notice {...gen.error} className="home-notice" focusKey={gen.errorTick} />}
          </>
        )}

        {(screen === "wait" || screen === "halted") && (
          <GeneratingProgress
            // not keyed by the run (2026-11-29): a remount per run replayed
            // the sleeve's deal-in on TRY AGAIN, over the sleeve already
            // there; it focuses the new run's headline itself (R3)
            stage={gen.stage}
            logTracks={gen.logTracks}
            submitted={gen.submitted}
            jam={runJam}
            run={gen.run}
            startedAt={gen.startedAt}
            finishing={gen.finishing}
            halted={gen.halted}
            errorTick={gen.errorTick}
            onStop={gen.stop}
            onStartOver={startOverFromHalt}
            announce={setAnnounce}
            composer={
              screen === "halted" ? (
                <>
                  {composer}
                  {hint}
                </>
              ) : undefined
            }
            highlight={highlight}
            onHighlight={setHighlight}
            limited={limited}
            hoodOpen={hoodOpen}
            onHoodOpen={setHoodOpen}
            isOwner={isOwner}
          />
        )}

        {loggedIn !== null && (screen === "home" || screen === "halted") && (
          // the home extras; on a phone they follow a halted run too (spec
          // §H), on a laptop the halted screen is the two columns alone
          <div className="home-extras">
            {/* the seed picker, opened from the composer-bar trigger; a
                chosen playlist collapses into the token docked on the
                composer */}
            <SeedPanel
              open={seed.open && !seed.armed}
              picker={seed}
              loggedIn={loggedIn}
              onClosed={() => seedEntryRef.current?.focus()}
            />

            {/* the prompt-optional contract while a seed is armed */}
            {seed.armed && (
              <div className="scope-line">
                prompt optional — the mixtape follows that playlist’s
                spirit; add words to steer it
              </div>
            )}

            {/* example chips: populate the prompt, stay editable. Right
                under the composer they feed, ahead of the sample */}
            <ExamplePrompts onPick={pickPrompt} />

            {/* this browser's presses, so a guest who didn't tap + in
                Spotify can get back to one */}
            <RecentMixtapes recent={recent.recent} showAll={recent.showAll} onToggle={recent.toggleShowAll} />

            {/* proof before more ways in */}
            <SampleCard onPick={pickPrompt} />

            {/* everyone's newest presses, minus this browser's own */}
            <LatestShelf
              latest={latest.latest}
              ownUrls={recent.recent.map((m) => m.url)}
              isOwner={isOwner}
              onHide={latest.hide}
            />

            <HomeNotes showConnect={loggedIn === false && SHOW_LOGS} />
          </div>
        )}

        {/* the card */}
        {card && (
          // --card-ink on the wrap too, so the session sheet beside the card
          // (a sibling) lights its query chips in the card's own ink
          <div className="card-wrap card-wrap--desk" style={{ "--card-ink": accentInkFor(card) } as React.CSSProperties}>
            {/* --desk: only this card-wrap gets the laptop's two columns; the
                share page (SharedMixtape) uses .card-wrap too and has no panel */}
            <MixtapeCard
              card={card}
              editable={editable}
              adjusting={refine.adjusting}
              chatter={refine.adjusting ? (refine.stage === "resolving" ? "resolving" : "rewinding") : null}
              swapping={refine.swapping}
              // only while the card can still be changed: on a saved
              // card "new" explains nothing
              fresh={editable ? refine.fresh : undefined}
              // and what each of them replaced ("was:"), on the same rule
              replaced={editable ? refine.replaced : undefined}
              // the refine in flight's change lines: its rows say what is
              // replacing them (empty when no refine is running)
              incoming={refine.log}
              saved={Boolean(save.playlistUrl)}
              onReorder={reorderCard}
              onSwap={refine.swap}
              // the restored card itself mounts quietly; a new one doesn't
              arrived={card !== restored?.card}
              announce={setAnnounce}
              refined={refined}
              traced={traced}
              onTrace={onRowTrace}
              provenanceOf={rowProvenance}
              sourceOf={rowSource}
            />

            {/* everything that acts on the card. On a laptop this is the
                panel beside the card (card.css, "desk"), three regions in one
                fixed order and fixed slots in every state (2026-11-29, panel
                round 3 L1): actions (Save and its one line; once saved, OPEN
                IN SPOTIFY and Share), refine (label, box, one status slot),
                record (how each take was made). Narrower, the panel and its
                regions have no box of their own (display: contents) and the
                page is the one column it always was. MixtapeCard stays
                outside it, first in .card-wrap: see its note on remounting.
                The laptop places the regions by grid row (card.css); the DOM
                keeps refine first, which the one-column page reads top to
                bottom. */}
            <div
              className="card-side"
              data-saved={save.playlistUrl ? "" : undefined}
              data-jam={card.mode === "jam" ? "" : undefined}
            >
              {/* second chance: refine the card in place — only in the
                  editable window, same gating as drag-to-reorder */}
              {/* up until the card is saved: while the save runs it stays,
                  disabled, so the column doesn't lose a region mid-press */}
              {!save.playlistUrl && (
                <RefinePanel
                  disabled={save.saving}
                  refine={refine}
                  jam={card.mode === "jam"}
                  hasTake={takes.current > 1}
                  limited={limited}
                  connected={loggedIn === true}
                  // /auth/status doesn't say it yet; never guessed
                  refineLimit={null}
                />
              )}

              {/* the actions region: one wrapper, always mounted, so its
                  place in the column never depends on which state is up */}
              <div className="side-actions">
                {/* save to spotify — primary action; everything else stays quiet */}
                {!save.playlistUrl && (
                  <SaveDock
                    saving={save.saving}
                    stage={save.stage}
                    verified={verifiedCount(card.tracks)}
                    total={card.tracks.length}
                    disabled={save.saving || refine.adjusting}
                    loggedIn={loggedIn}
                    onSave={save.save}
                    jam={card.mode === "jam"}
                    // the one line under Save: a save's notice takes its place;
                    // otherwise it stays, true while a refine or the save runs
                    note={save.error ? "none" : "shown"}
                    extra={
                      card.mode === "jam" && (
                        <ShareButton
                          title={card.title}
                          url={shareSet.link}
                          kind="set"
                          where="card"
                          className="btn-share jam-share-set"
                          // capitals like every other press button (L4)
                          label="SHARE THE SET — NO SPOTIFY NEEDED"
                          ariaLabel="Share the set — no Spotify needed"
                          announce={setAnnounce}
                          disabled={save.saving || refine.adjusting}
                          onOutcome={(outcome, url) => shareSet.showUrl(outcome === "failed" ? url : null)}
                        />
                      )
                    }
                  />
                )}
                {/* the save's notice, right under the button that failed */}
                {!save.playlistUrl && save.error && (
                  <Notice
                    {...save.error}
                    className="save-notice"
                    focusKey={save.errorTick}
                    aside={save.error.aside}
                    actions={
                      save.error.action === "retry" ? (
                        <button type="button" className="btn-ghost btn-ghost--text" onClick={save.save}>
                          Try saving again
                        </button>
                      ) : save.error.action === "open" && save.error.playlistUrl ? (
                        <a
                          className="btn-ghost btn-ghost--text"
                          href={save.error.playlistUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="Open the playlist in Spotify (opens a new tab)"
                        >
                          Open it in Spotify <span aria-hidden>↗</span>
                        </a>
                      ) : undefined
                    }
                  />
                )}
                {/* the link itself, when neither the share sheet nor the
                    clipboard would take it: select it by hand. A note in the
                    one message style (L2), not a bare line */}
                {!save.playlistUrl && shareSet.shownUrl && (
                  <Notice
                    {...SHARE_LINK_BY_HAND}
                    className="share-notice jam-share-link"
                    actions={<a href={shareSet.shownUrl}>{shareSet.shownUrl}</a>}
                  />
                )}
                {!save.playlistUrl && shareSet.error && (
                  // no "Try again" of its own: the share button is right above
                  // it, and a second control for one action is noise (2026-11-29)
                  <Notice {...shareSet.error} className="share-notice" focusKey={shareSet.errorTick} />
                )}
                {save.playlistUrl && (
                  <PressedPanel
                    playlistUrl={save.playlistUrl}
                    savedToLibrary={save.savedToLibrary}
                    card={card}
                    announce={setAnnounce}
                    // a save made in this page load, not one restored with the card
                    arrived={save.playlistUrl !== restored?.playlistUrl}
                  />
                )}
              </div>

              {/* a page action, not a card action: on a laptop it rides the
                  header band, right-aligned to this panel (card.css); on a
                  phone it stays here, under the card, as it always was */}
              <button
                onClick={startOver}
                // disabled while adjusting or saving: the in-flight refine or
                // press would land its result right back on the cleared state
                disabled={refine.adjusting || save.saving}
                className="btn-ghost card-again"
              >
                <span className="card-again-desk">+ New mixtape</span>
                <span className="card-again-phone">make another one</span>
              </button>

              {/* how each take was made (RunPanel, record mode): the run,
                  observed, kept beside the card; on a phone a closed
                  "How it was made" at the end */}
              <div className="card-record">
                <RunPanel
                  mode="record"
                  runs={recordRuns}
                  shownTake={shownTake}
                  onShowTake={setShownChoice}
                  currentTake={takes.current}
                  undoneTakes={takes.undone}
                  highlight={highlight}
                  onHighlight={setHighlight}
                  trackLabel={(key) => cardTrackLabel(card, key)}
                  restored={recordRuns.length === 0 && Boolean(restored)}
                  savedTake={save.playlistUrl ? save.savedTake : null}
                  // a running refine's clock: the trace's now-line moves on
                  // its own between events (R1, 2026-11-29)
                  startedAt={refine.startedAt ?? undefined}
                  hoodOpen={hoodOpen}
                  onHoodOpen={setHoodOpen}
                  // a running refine, then its outcome and undo, take the
                  // sheet head's line (a laptop): never under the old take's
                  // line, and nothing under the box moves the sheet
                  made={made}
                  canUseTake={takeUsable}
                  onUseTake={putTakeBack}
                  useTakeAside={undoAside({ limited, connected: loggedIn === true })}
                  isOwner={isOwner}
                  liveSlot={!save.playlistUrl && refine.adjusting ? <RefineLiveStatus refine={refine} /> : null}
                  outcomeSlot={
                    !save.playlistUrl && refine.outcome && !refine.adjusting ? (
                      <RefineOutcome refine={refine} limited={limited} connected={loggedIn === true} />
                    ) : null
                  }
                />
              </div>
            </div>
          </div>
        )}
      </main>

      {/* the server's log tail — the answer to "check the server logs".
          A permanent "logs" pill reads as part of the product to a first-time
          visitor, so it only renders in dev or behind ?debug. */}
      {SHOW_LOGS && <LogConsole />}

      {/* the thread (Stage C), unmounted 2026-11-30 (inspector plan item 3): to bring the lines back, restore
          `import Thread from "./components/Thread"` and <Thread log={card ? (recordRuns.find((r) => r.take === shownTake) ?? recordRuns[recordRuns.length - 1] ?? null) : (gen.run ?? null)} highlight={highlight} hoodOpen={hoodOpen} /> here */}
    </div>
    </HoodOpenContext.Provider>
  );
}
