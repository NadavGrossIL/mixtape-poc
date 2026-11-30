import { type CSSProperties, Fragment, useEffect, useRef } from "react";
import TrackList from "./TrackList";
import StudioChatter, { type ChatterPool } from "./StudioChatter";
import useJamNow from "../hooks/useJamNow";
import useWakeLock from "../hooks/useWakeLock";
import { BRAND } from "../brand";
import { accentInkFor, foundOnSpotify, type ReplacedSong } from "../card";
import { cardFacts, type AdjustLogLine, type MixCard, type Track } from "../types";

// The mixtape card itself: spine, eyebrow, title, vibe, prompt line, the
// legend, the sortable track list and the footer. `saved` is "a playlist
// was pressed from it" (the legend's wording). It focuses its own title
// when it mounts, which is when a card arrives.
// a card nothing was refined on (the share page, a restored card)
const NO_FRESH: string[] = [];
// and no refine in flight
const NO_INCOMING: AdjustLogLine[] = [];
// and nothing replaced
const NO_REPLACED: ReplacedSong[] = [];

export default function MixtapeCard({
  card,
  editable,
  adjusting,
  swapping,
  fresh = NO_FRESH,
  incoming = NO_INCOMING,
  replaced = NO_REPLACED,
  saved,
  onReorder,
  onSwap,
  arrived = true,
  announce = () => {},
  refined = null,
  traced,
  onTrace,
  provenanceOf,
  sourceOf,
  chatter = null,
}: {
  // a running refine's joke line, as a margin note at the card's foot (a
  // laptop; panel round 4: never beside the status)
  chatter?: ChatterPool | null;
  card: MixCard;
  editable: boolean;
  adjusting: boolean;
  swapping: number | null;
  // the songs the last refine or replace put on the card (useRefine)
  fresh?: string[];
  // the change lines of the refine in flight (useRefine's log), so the rows
  // being replaced say so on the card, not only in the log beside it
  incoming?: AdjustLogLine[];
  // what each of those songs replaced, for its row's "was:" line (useRefine)
  replaced?: ReplacedSong[];
  saved: boolean;
  onReorder: (activeId: string, overId: string) => void;
  onSwap: (i: number, t: Track) => void;
  // false for a card restored after Back or a reload (currentCard.ts): the
  // browser puts the visitor back where they were, so focus doesn't move
  arrived?: boolean;
  // App's polite live region: a jam card says which song the room is on
  announce?: (line: string) => void;
  // the refine notes behind the take on the card (App's takes, refineRun.ts;
  // 2026-11-29 spec §F): the prompt line adds "refined: …". Display only —
  // nothing is added to the card object, which a refine sends back to the
  // model. No "TAKE 2" stamp (2026-11-30, inspector plan item 7): the take
  // tab and the refine's outcome line already say it.
  refined?: string | null;
  // the run panel's linked hover and each row's provenance (TrackList)
  traced?: readonly string[];
  onTrace?: (key: string | null) => void;
  provenanceOf?: (key: string, artist: string) => string | null;
  // each row's visible source line, only while "How it was made" is open
  // (App, plainRun.ts songOrigin); absent, the rows show none
  sourceOf?: (key: string) => string | null;
}) {
  const accentInk = accentInkFor(card);
  const titleRef = useRef<HTMLHeadingElement | null>(null);

  // Move focus to the result when it lands, so keyboard and
  // screen-reader users aren't stranded back at the prompt. Only when a card
  // arrives where there was none: a reorder, a swap or a refine is a new
  // card object too, and focusing the title on those jumped the page away
  // from the row the visitor was working on.
  //
  // A mount effect, replacing App's hadCardRef and its effect on [card].
  // Same trigger: App renders this exactly while `card` is non-null, at a
  // fixed place in the tree, so it mounts exactly when a card arrives where
  // there was none, and a reorder, swap or refine re-renders this same
  // instance. Never give it (or TrackList) a `key` such as the title: a
  // refine would then remount it, steal focus to the title and drop
  // TrackList's pending keyboard-drop refocus. On the arrival commit
  // TrackList's [tracks] effect runs first (child before parent) but has no
  // pending row, so only this one moves focus. Mount-only is safe because
  // there is no StrictMode (main.tsx); under it this would run twice.
  useEffect(() => {
    if (arrived) titleRef.current?.focus();
  }, []);
  const jam = card.mode === "jam";
  const playing = useJamNow(card, announce);
  const wake = useWakeLock();
  // a setlist's header keeps only the runtime: the era range is a mixtape's
  // boast, and cardFacts drops the runtime when no track has a duration
  const facts = jam
    ? ["SETLIST", `${card.tracks.length} SONGS`, ...cardFacts(card.tracks).filter((f) => f.endsWith(" MIN"))]
    : ["SIDE A", `${card.tracks.length} TRACKS`, ...cardFacts(card.tracks)];
  return (
    // a jam card is the same card with a modifier (jam.css), not a fork:
    // focus, drag and the rows stay one implementation
    // --card-ink: the accent ink, for the row the run panel's hover lights
    <div
      className={jam ? "card card--jam" : "card"}
      data-mode={jam ? "jam" : undefined}
      style={{ "--card-ink": accentInk } as CSSProperties}
    >
      {jam ? (
        // the gaffer tape over the top corners; decorative
        <>
          <span className="jam-tape jam-tape--left" aria-hidden />
          <span className="jam-tape jam-tape--right" aria-hidden />
        </>
      ) : (
        <div className="spine" style={{ background: accentInk }}>
          <span className="spine-text">{card.title.toUpperCase()}</span>
        </div>
      )}

      <div className="card-body">
        {/* facts and date in two spans so a narrow card wraps at the
            date; each fact is its own no-wrap span so a line never
            breaks inside "1984–2018" */}
        <div className="eyebrow">
          <span>
            {facts.map((fact, i) => (
              <Fragment key={fact}>
                {i > 0 && " · "}
                <span className="fact">{fact}</span>
              </Fragment>
            ))}
          </span>
          {/* a jam card's one header control: the room plays from a phone
              that must not lock mid-song. Opt-in, and only where the
              browser can do it */}
          {jam && wake.supported && (
            <button
              type="button"
              className="jam-wake"
              aria-pressed={wake.on}
              onClick={wake.toggle}
            >
              keep screen on
            </button>
          )}
          {/* the right-hand stamp: the cut date, on every take (2026-11-30:
              a "TAKE 2" here said the take a third time, after its tab and
              the refine's outcome line) */}
          {!jam && (
            <span>
              {"CUT " +
                new Date()
                  .toLocaleDateString("en-GB", {
                    day: "2-digit",
                    month: "short",
                    year: "2-digit",
                  })
                  .toUpperCase()}
            </span>
          )}
        </div>
        <h2 className="card-title" tabIndex={-1} ref={titleRef}>
          {card.title}
        </h2>
        <div className="vibe" style={jam ? undefined : { borderColor: accentInk }}>
          “{card.vibe}”
        </div>
        <div className="prompt-line">
          {card.prompt && (
            <>
              prompted: <em>{card.prompt}</em>
            </>
          )}
          {card.prompt && card.seed && " · "}
          {card.seed && (
            <>
              in the spirit of: <em>{card.seed.name}</em>
            </>
          )}
          {refined && (
            <>
              {(card.prompt || card.seed) && " · "}
              refined: <em>{refined}</em>
            </>
          )}
        </div>

        {/* how the list works, said before the list. It used to be the
            card's last line, under eight rows — read after the fact,
            if at all. */}
        <div className="card-legend">
          {/* keyed to "not saved yet", not to `editable`: that goes
              false the moment save is tapped, and the shorter text
              shifted the whole list up a line on a phone. A jam card
              names every site its chips open, so no tap surprises. */}
          {/* Spotify's check, first and kept (card.ts foundOnSpotify): the
              waiting screen's "✓ on Spotify" ticks used to vanish with it
              (2026-11-29). Here because the legend already wraps freely;
              the eyebrow's no-wrap stamps would have added a phone line. */}
          <span className="card-found">{foundOnSpotify(card.tracks)}</span>
          {/* "click" on a laptop, "tap" on a phone (card.css): the demo is
              the laptop, where "tap" was a phone word (2026-11-29) */}
          {jam ? (
            " · " + JAM_LEGEND
          ) : (
            <>
              {" · "}
              <span className="card-legend-click">click</span>
              <span className="card-legend-tap">tap</span> to play
            </>
          )}
          {/* every interaction says what it does (the owner's rule): the
              drag gets its shortest hint. Its own unbreakable phrase: the
              longer legend broke it as "drag ⋮⋮ to / reorder" */}
          {!saved && (
            <>
              {" · "}
              <span className="card-legend-step">{jam ? "drag ⋮⋮ to reshuffle" : "drag ⋮⋮ to reorder"}</span>
            </>
          )}
        </div>
        {/* said before it happens, so the mark is never a surprise */}
        {jam && <div className="jam-now-hint">the song you open is marked NOW</div>}

        <TrackList
          tracks={card.tracks}
          accentInk={accentInk}
          editable={editable}
          adjusting={adjusting}
          swapping={swapping}
          fresh={fresh}
          incoming={incoming}
          replaced={replaced}
          onReorder={onReorder}
          onSwap={onSwap}
          // the card's own mode, not the composer's toggle
          jam={jam}
          nowAt={playing.index}
          nextAt={playing.next}
          onOpenLink={jam ? playing.mark : undefined}
          onClearNow={playing.clear}
          traced={traced}
          onTrace={onTrace}
          provenanceOf={provenanceOf}
          sourceOf={sourceOf}
        />

        {chatter && <StudioChatter pool={chatter} variant="margin" />}
        <div className="card-footer">
          <span className="footer-brand">
            {BRAND} · {jam ? "JAM NIGHT" : "STEREO"}
          </span>
          {!jam && <div className="barcode" aria-hidden />}
        </div>
      </div>
    </div>
  );
}

const JAM_LEGEND = "links open Ultimate Guitar, Chordify, Songsterr, Genius and Spotify";
