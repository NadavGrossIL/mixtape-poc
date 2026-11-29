import { useEffect, useRef, useState } from "react";
import { type MixCard } from "./types";
import { reorderTracks, runReceipt, verifiedCount } from "./card";
import { SHOW_LOGS } from "./debug";
import { loadCurrentCard, saveCurrentCard } from "./currentCard";

// a getter, not a value: reading `window.sessionStorage` itself can throw
// (blocked storage); currentCard.ts catches that
const tabStorage = () => window.sessionStorage;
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
import ErrorAlert from "./components/ErrorAlert";
import SeedPanel from "./components/SeedPanel";
import RecentMixtapes from "./components/RecentMixtapes";
import SampleCard from "./components/SampleCard";
import LatestShelf from "./components/LatestShelf";
import ExamplePrompts from "./components/ExamplePrompts";
import HomeNotes from "./components/HomeNotes";
import GeneratingProgress from "./components/GeneratingProgress";
import MixtapeCard from "./components/MixtapeCard";
import RefinePanel from "./components/RefinePanel";
import SaveDock from "./components/SaveDock";
import PressedPanel from "./components/PressedPanel";
import ShareButton from "./components/ShareButton";
import LogConsole from "./components/LogConsole";
import RunReceipt from "./components/RunReceipt";

// The one screen, as a composition root: it owns what several concerns
// share (the prompt and its hint, the card, the live region, the prompt's
// focus), calls one hook per concern and wires them together, and lays out
// the home screen, the waiting screen and the card screen. Each run's
// state and request live in its hook (hooks/), each surface in its
// component (components/), and the decisions worth unit-testing in pure
// modules beside this file (card.ts, seed.ts, the *Run.ts reducers…).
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

  // shared by several concerns below, so owned here: the prompt is typed
  // or picked from the chips; the card is made, refined,
  // reordered and cleared; the hint and the live region are written by
  // almost everything
  const [prompt, setPrompt] = useState("");
  // The card on screen survives Back and a reload in this tab
  // (currentCard.ts): read once here, written by the effect below.
  const [restored] = useState(() => loadCurrentCard(tabStorage));
  const [card, setCard] = useState<MixCard | null>(restored?.card ?? null);
  // the card the last generate delivered, before any refine: the run
  // receipt's "first version" (card.ts runReceipt). Null for a restored card.
  const [madeCard, setMadeCard] = useState<MixCard | null>(null);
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
    announce: setAnnounce,
    onSaved: ({ title, url }) => {
      recent.record({ title, url, pressedAt: Date.now() });
      latest.reload();
    },
    initialPlaylistUrl: restored?.playlistUrl ?? null,
    initialSavedToLibrary: restored?.savedToLibrary ?? false,
  });

  // keep this tab's copy of the card current: every change, the save that
  // pressed it, and null when the card goes
  useEffect(() => {
    saveCurrentCard(
      tabStorage,
      card ? { card, playlistUrl: save.playlistUrl, savedToLibrary: save.savedToLibrary } : null
    );
  }, [card, save.playlistUrl, save.savedToLibrary]);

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
      setMadeCard(doneCard);
      // The card records the seed (card.seed, printed on the sleeve); the
      // armed seed must not silently ride along into the next generation.
      // A failed run keeps it, so "try the same prompt again" stays true.
      seed.clearAfterRun();
    },
    onSeedNamed: (name) => seed.nameFromServer(name),
  });

  // refine and swap; blocked while a mixtape is being made or saved
  const refine = useRefine({
    card,
    blocked: gen.loading || save.saving,
    announce: setAnnounce,
    onCard: setCard,
  });

  // a jam set's other way out: its page, without a Spotify save
  const shareSet = useShareSet({ card });

  // a card on screen that no playlist was pressed from: leaving asks first
  // (useUnsavedCardGuard), and so does "make another one"
  const unsavedCard = Boolean(card) && !save.playlistUrl;
  useUnsavedCardGuard(unsavedCard);

  // The last card and everything hanging off it: its save and its refine.
  // A new run's start and "make another one" both clear it. Nulling the
  // card in the same batch as a run's start is what keeps `loading ⇒ !card`
  // (and a refine needs a card, so `adjusting ⇒ card`).
  const clearDraft = () => {
    setCard(null);
    setMadeCard(null);
    save.reset();
    refine.reset();
    shareSet.reset();
  };

  // the composer's MAKE THE MIXTAPE; not while a refine is in flight (the
  // run's own "already loading" guard is in useGeneration)
  const onGenerate = (p?: string) => {
    if (refine.adjusting) return;
    gen.generate(p);
  };

  // "make another one": asks first if the card was never pressed
  const startOver = () => {
    if (
      unsavedCard &&
      !window.confirm("This mixtape isn’t on Spotify yet. Start over and lose it?")
    ) {
      return;
    }
    clearDraft();
    focusPrompt();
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

  // the run receipt beside the card (RunReceipt.tsx); null without a run
  const receipt = card ? runReceipt(gen.searches, gen.logTracks, madeCard, card) : null;

  return (
    // data-busy: a run is in flight. Styles use it to tuck the header and
    // prompt box away on a laptop so the card's place never moves.
    <div className="app" data-busy={gen.loading ? "" : undefined}>
      {/* screen-reader milestones: one line per stage, never per token */}
      <div className="vh" role="status" aria-live="polite">
        {announce}
      </div>

      <SiteHeader compact={Boolean(card)} />

      <main className="main-col">
        {loggedIn === null && !card && <div className="checking">checking the deck…</div>}

        {/* no login gate: anyone past the door can make a mixtape. A
            connected Spotify (the allowlisted few) only adds the shelf picker
            and the 0-tap save; everyone else keeps the playlist with one
            tap in Spotify. */}
        {loggedIn !== null && !card && (
          <>
            {/* the composer card — one bounded surface for everything that
                composes the request: docked seed token, prompt, seed trigger,
                submit. While a card is on the table this whole section
                unmounts: one live text input on screen, ever. */}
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
              jamOffered={jamMode}
              jam={jam}
              onJamChange={setJam}
            />
            {inputHint && (
              <div className="input-hint" role="alert">
                {inputHint}
              </div>
            )}
            {/* failures and the daily cap live right under the button that
                caused them. They used to render after the whole empty state,
                which on a phone put them below the fold — the button snapped
                from STOP back to MAKE THE MIXTAPE and looked inert. With
                focusKey it scrolls itself into view and takes focus. */}
            {gen.error && (
              <ErrorAlert
                message={gen.error.message}
                detail={gen.error.detail}
                booked={gen.error.booked}
                focusKey={gen.errorTick}
              />
            )}

            {!gen.loading && (
              <>
                {/* the seed picker, opened from the composer-bar trigger; a
                    chosen playlist collapses into the token docked on the
                    composer */}
                {seed.open && !seed.armed && (
                  <SeedPanel picker={seed} loggedIn={loggedIn} />
                )}

                {/* the prompt-optional contract while a seed is armed. The
                    unseeded caption ("takes about a minute — every track is
                    checked on Spotify") is gone: the header says what comes
                    back and the waiting screen says how long, so here it was
                    a third telling. */}
                {seed.armed && (
                  <div className="scope-line">
                    prompt optional — the mixtape follows that playlist’s
                    spirit; add words to steer it
                  </div>
                )}

                {/* example chips: populate the prompt, stay editable. Right
                    under the composer they feed, ahead of the sample: a
                    stranger who reads "what you get" first and only then
                    finds the ways in, below the fold, scrolled past them */}
                <ExamplePrompts onPick={pickPrompt} />

                {/* this browser's presses, so a guest who didn't tap + in
                    Spotify can get back to one. Under the example prompts,
                    above the sample: for a returning visitor their own tapes
                    outrank a stranger's. Newest three, the
                    rest behind one toggle, so it never outgrows the composer. */}
                <RecentMixtapes
                  recent={recent.recent}
                  showAll={recent.showAll}
                  onToggle={recent.toggleShowAll}
                />

                {/* proof before more ways in: on a phone this was under the
                    chips and two gaps, off the first screen entirely */}
                <SampleCard onPick={pickPrompt} />

                {/* everyone's newest presses: real results a stranger can
                    open before typing anything. Under the sample (what you
                    get → what people got), minus this browser's own, which
                    "your mixtapes" already lists. Absent when empty. */}
                <LatestShelf
                  latest={latest.latest}
                  ownUrls={recent.recent.map((m) => m.url)}
                  isOwner={isOwner}
                  onHide={latest.hide}
                />

                <HomeNotes showConnect={loggedIn === false && SHOW_LOGS} />
              </>
            )}
          </>
        )}

        {gen.loading && (
          <GeneratingProgress
            stage={gen.stage}
            logTracks={gen.logTracks}
            searches={gen.searches}
            submitted={gen.submitted}
            jam={jamMode && jam}
          />
        )}

        {/* the card */}
        {card && (
          <div className="card-wrap card-wrap--desk">
            {/* --desk: only this card-wrap gets the laptop's two columns; the
                share page (SharedMixtape) uses .card-wrap too and has no panel */}
            <MixtapeCard
              card={card}
              editable={editable}
              adjusting={refine.adjusting}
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
            />

            {/* everything that acts on the card. On a laptop this is the
                panel beside the card (card.css, "desk"), so the refine box,
                its log and the save button stay in view next to all eight
                rows; narrower it has no box of its own (display: contents)
                and the page is the one column it always was. MixtapeCard
                stays outside it, first in .card-wrap: see its note on
                remounting. On a laptop the save comes first and the refine
                box under it (card.css `order`, 2026-11-29), so a refine's
                log grows into the space below instead of shoving the save
                button down and back; the DOM keeps this order, which the
                one-column page reads top to bottom. */}
            <div className="card-side">
            {/* second chance: refine the card in place — only in the editable
                window, same gating as drag-to-reorder */}
            {editable && <RefinePanel refine={refine} jam={card.mode === "jam"} />}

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
                extra={
                  card.mode === "jam" && (
                    <ShareButton
                      title={card.title}
                      url={shareSet.link}
                      kind="set"
                      where="card"
                      className="btn-share jam-share-set"
                      label="Share the set — no Spotify needed"
                      ariaLabel="Share the set — no Spotify needed"
                      announce={setAnnounce}
                      disabled={save.saving || refine.adjusting}
                      onOutcome={(outcome, url) => shareSet.showUrl(outcome === "failed" ? url : null)}
                    />
                  )
                }
              />
            )}
            {/* the link itself, when neither the share sheet nor the
                clipboard would take it: select it by hand */}
            {!save.playlistUrl && shareSet.shownUrl && (
              <div className="save-note jam-share-link">
                <a href={shareSet.shownUrl}>{shareSet.shownUrl}</a>
              </div>
            )}
            {!save.playlistUrl && shareSet.error && (
              <ErrorAlert message={shareSet.error} booked={false} focusKey={shareSet.errorTick} />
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
            {save.error && (
              <ErrorAlert
                message={save.error.message}
                booked={save.error.booked}
                focusKey={save.errorTick}
              />
            )}

            <button
              onClick={startOver}
              // disabled while adjusting or saving: the in-flight refine or
              // press would land its result right back on the cleared state
              disabled={refine.adjusting || save.saving}
              className="btn-ghost card-again"
              style={{ marginTop: 20 }}
            >
              make another one
            </button>

            {/* how this card was made, from the run that made it; laptop
                only (card.css) and absent for a restored card */}
            {receipt && <RunReceipt receipt={receipt} searches={gen.searches} timing={gen.timing} />}
            </div>
          </div>
        )}
      </main>

      {/* the server's log tail — the answer to "check the server logs".
          A permanent "logs" pill reads as part of the product to a first-time
          visitor, so it only renders in dev or behind ?debug. */}
      {SHOW_LOGS && <LogConsole />}
    </div>
  );
}
