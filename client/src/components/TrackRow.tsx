import { type CSSProperties, Fragment, type MouseEvent, type RefObject, useContext, useId } from "react";
import { HoodOpenContext } from "./UnderTheHood";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { followSpotifyLink, noteOutboundLink } from "../spotifyLink";
import { cleanTitle, jamLinks } from "../jamLinks";
import { track } from "../analytics";
import { type Track } from "../types";
import { displayTitle, listedAs } from "../displayTitle";
import { UNSURE_CHECKED, UNSURE_KEEP, UNSURE_KEPT, UNVERIFIED_HELP } from "../messages";

// what "unverified" means on a jam card's tag (its tooltip). One word for
// both "no match" and "not checked", which the client can't tell apart. A
// mixtape row says it in its "wasn't sure" block instead (UNSURE_*).
const UNVERIFIED_JAM_TITLE = UNVERIFIED_HELP;

// One row on the sleeve. The entire row is the drag surface (dnd-kit sortable);
// while not editable it degrades to the plain link row it always was.
// While a refine is in flight, drag and the swap button are disabled — the
// server merges against the card the client sent, so mid-flight edits would
// be clobbered by the merged result.
//
// The row is an <li>, not a link: a <button> inside an <a> is invalid HTML,
// and iOS VoiceOver read the whole row as one element, so "replace" was out
// of a screen reader's reach. The link is the title, stretched over the row
// by `.track-title a::after` (card.css) so a click anywhere still opens the
// song; the grip, the replace button and the unverified tag sit above that
// overlay. Reading order: the song link, then replace.
//
// A jam card's row (card.mode "jam") has no hidden links at all: the owner's
// rule is that nothing on it surprises (docs/demos/jam-design-brief.md). Its
// title is plain text with no overlay, its art is only a picture, and the
// chips under the entry are the row's only links, each naming its site.
interface TrackRowProps {
  id: string;
  t: Track;
  index: number;
  accentInk: string;
  editable: boolean;
  adjusting: boolean;
  replacing: boolean;
  // the last refine or replace put this song here: it carries a "new" tag
  fresh: boolean;
  // a typed refine's change line names this row's place: the song coming in
  // (refineRun.ts incomingSongs), or null
  incoming: { artist: string; title: string } | null;
  // the song the last refine or replace put this one in place of (card.ts
  // replacedSongs), or null
  was: { artist: string; title: string } | null;
  href: string;
  justDragged: RefObject<boolean>;
  onSwap: (byKeyboard: boolean) => void;
  // a jam card's row: plain title, and the link chips under the entry
  jam: boolean;
  // a jam row's place in the room: the song being played, or the next one
  now: "now" | "next" | null;
  // any of a jam row's links was opened: it becomes the now-playing row
  onOpenLink: () => void;
  onClearNow?: () => void;
  // the run panel's linked hover (2026-11-29, spec §B): this row is a song
  // the highlighted search produced, or the song itself; and the row's own
  // hover or focus, which lights its search in the panel. Visual only: no
  // scroll, no focus move.
  traced?: boolean;
  onTrace?: (on: boolean) => void;
  traceKey?: string; // the row's trackId, for the thread (Thread.tsx) to find it
  // where the song came from, for a screen reader (runLog.ts provenanceOf);
  // the card itself shows nothing new per row
  provenance?: string | null;
  // where the song came from, shown under the note while "How it was made"
  // is open (2026-11-30, inspector plan item 1; plainRun.ts songOrigin):
  // "From “Calexico” · Spotify's 2nd result". null: no line
  source?: string | null;
}

export default function TrackRow({ id, t, index, accentInk, editable, adjusting, replacing, fresh, incoming, was, href, justDragged, onSwap, jam, now, onOpenLink, onClearNow, traced = false, onTrace, traceKey, provenance = null, source = null }: TrackRowProps) {
  const descId = useId();
  const sourceId = useId();
  const unsureId = useId();
  // a mixtape row only: a jam row's chips already fill the space under its note
  const sourceLine = !jam && source ? source : null;
  // "How it was made" open: the line is shown. Closed, it stays in the DOM
  // folded to 0px, aria-hidden and visibility: hidden, so it can unfold in
  // the same frame and on the same curve as the sheet's region (card.css)
  const sourceOpen = useContext(HoodOpenContext);
  const sourceShown = sourceOpen ? sourceLine : null;
  const fold = (base: string) => ({
    className: base + " track-fold" + (sourceOpen ? " is-open" : ""),
    "aria-hidden": sourceOpen ? undefined : true,
    // the row's place, for an optional top-to-bottom stagger (--hood-stagger)
    style: { "--row": index } as CSSProperties,
  });
  // Spotify couldn't confirm this song, on a mixtape (2026-11-30, inspector
  // plan item 8): the row's one "wasn't sure" block — what was checked, then
  // the choice. It replaces the "not on Spotify" stamp, the hidden help and
  // the bare replace button, so the row says it once.
  const unsure = !jam && !t.resolved;
  // Display titles (displayTitle.ts): release furniture like "- Remastered
  // 2013" goes, Spotify's own title stays in the tooltip, the href and
  // everything sent anywhere. A jam row keeps jamLinks' cleanTitle.
  const shown = jam ? cleanTitle(t.title) : displayTitle(t.title, t.artist);
  const nameOf = (s: { artist: string; title: string }) => (jam ? cleanTitle(s.title) : displayTitle(s.title, s.artist));
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id, disabled: !editable || adjusting });

  const openSong = (e: MouseEvent) => {
    // the click that follows a drop must not open the track
    if (justDragged.current) {
      e.preventDefault();
      return;
    }
    followSpotifyLink(e, href);
  };

  // the one replace control, placed per mode: under the note on a mixtape,
  // at the end of the artist line on a jam card (saves a line per row)
  const swapButton = editable && (
    <button
      type="button"
      className="swap-btn"
      disabled={adjusting}
      title={
        jam
          ? "Swap this song for a different one that fits the set"
          : "Replace this song with a different one that fits the mixtape"
      }
      aria-label={`Replace track ${index + 1}, ${t.artist} — ${shown}, with a different song`}
      // keep the button out of the row's drag-activation path —
      // each sensor listens on its own start event
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      // and out of the keyboard sensor's: Space on the button is a
      // replace, never a pickup (the activator check says so too)
      onKeyDown={(e) => e.stopPropagation()}
      // a click made by the keyboard has no pointer presses to count
      onClick={(e) => onSwap(e.detail === 0)}
    >
      {/* "↻ swap" read as reload or as "swap places"; the verb says
          what happens to this song, and phones keep the word too */}
      <span aria-hidden className="swap-icon">↻</span>
      <span className="swap-label">{jam ? "swap song" : unsure ? "replace it" : "replace"}</span>
    </button>
  );

  const title = shown;

  // The row a refine is replacing, said on the row: the old song fades as a
  // replace's does, and one line says it is being replaced, so the card and
  // the refine log beside it tell the same story while the run is still
  // going (2026-11-29). On a mixtape it takes the replace button's line —
  // that button is disabled for the whole run — so a phone's row does not
  // grow; on a jam card the button sits in the artist line, so this goes
  // under the note. One line, cut short with an ellipsis. aria-hidden: the
  // live region narrates the run's milestones, and a line per row would be
  // chatter on top of it.
  const incomingLine = incoming && (
    <div className="track-incoming" aria-hidden>
      {/* no incoming name (2026-11-29): with the old song still drawn
          above it the row read as two songs; the new one shows when it lands */}
      Being replaced…
    </div>
  );

  return (
    <li
      ref={setNodeRef}
      // The listeners sit on the row, so a mouse drags from anywhere on it
      // (events from the link bubble up) and GripTouchSensor sees touches on
      // the grip. Keyboard pickup is narrowed to the link: it is the
      // activator node, and dnd-kit's KeyboardSensor ignores a Space whose
      // target is not the activator.
      {...(editable ? listeners : {})}
      // An <a href> and an <img> are natively draggable: without this, Chrome
      // starts its own drag on the same gesture and dnd-kit's reorder never
      // lands.
      onDragStart={editable ? (e) => e.preventDefault() : undefined}
      className={
        "track-row" +
        (isDragging ? " dragging" : "") +
        // a replace's own row keeps its spinning button until its change
        // line lands; then it is marked like every other incoming row
        (replacing && !incoming ? " replacing" : "") +
        (incoming ? " incoming" : "") +
        (now === "now" ? " jam-now" : "") +
        (traced ? " is-traced" : "")
      }
      data-trace-key={traceKey}
      onPointerEnter={onTrace ? () => onTrace(true) : undefined}
      onPointerLeave={onTrace ? () => onTrace(false) : undefined}
      onFocus={onTrace ? () => onTrace(true) : undefined}
      onBlur={onTrace ? () => onTrace(false) : undefined}
      aria-current={now === "now" ? "true" : undefined}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        // a jam row is not a link: no pointer hand promising a tap
        cursor: editable ? "grab" : jam ? "auto" : "pointer",
        // manipulation (not none): only the grip drags on touch, so swipes
        // over the rest of the row must still scroll the page
        touchAction: editable ? "manipulation" : "auto",
      }}
    >
      {editable && (
        // the "this row moves" sign. A mouse drags from anywhere on the row
        // (here it is the hint, with the grab cursor); on touch this is the
        // only place a drag starts (GripTouchSensor).
        // Hidden from assistive tech: the song link is the keyboard handle.
        <span className="grip" data-grip aria-hidden>
          <svg viewBox="0 0 8 14" width="8" height="14">
            {[2, 7, 12].map((y) =>
              [2, 6].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.3" />)
            )}
          </svg>
        </span>
      )}
      {jam ? (
        // the setlist's red marker number, written over the art's corner
        <div className="jam-art">
          {t.resolved && t.albumArt ? (
            <img src={t.albumArt} alt="" className="album-art" draggable={false} />
          ) : (
            <div className="album-art-placeholder" />
          )}
          <span className="jam-num">{index + 1}</span>
        </div>
      ) : (
        <>
          {t.resolved && t.albumArt ? (
            <img src={t.albumArt} alt="" className="album-art" draggable={false} />
          ) : (
            <div className="album-art-placeholder" />
          )}
          <div className="track-num" style={{ color: accentInk }}>
            {String(index + 1).padStart(2, "0")}
          </div>
        </>
      )}
      <div className="track-main">
        {/* the room's place in the set. The NOW tag is its own undo: a
            labelled button, kept out of the row's drag like replace */}
        {now === "now" && (
          <button
            type="button"
            className="jam-now-tag"
            aria-label={`Now playing: ${title}. Clear the mark`}
            title="Clear the now-playing mark"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onTouchStart={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={onClearNow}
          >
            <span className="jam-now-label">NOW</span>
            <span className="jam-now-clear">clear ×</span>
          </button>
        )}
        {now === "next" && <div className="jam-next-tag">UP NEXT</div>}
        <div className="track-title">
          {jam ? (
            // Plain text, not a link (no surprises). Still an <a>, without an
            // href, because two things look for `.track-title a`: dnd-kit's
            // keyboard pickup needs a focusable activator, and TrackList
            // puts focus back on it after a keyboard drop. While editable it
            // takes dnd-kit's own attributes and is announced as a sortable
            // button; otherwise it is inert text.
            <a
              ref={editable ? setActivatorNodeRef : undefined}
              {...(editable ? attributes : {})}
            >
              {title}
            </a>
          ) : (
            <a
              ref={editable ? setActivatorNodeRef : undefined}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              draggable={editable ? false : undefined}
              // Only dnd-kit's keyboard instructions ("press space bar to pick
              // up") come along from its `attributes`: its role="button" and
              // aria-roledescription="sortable" would have hidden that this
              // is a link, and a link is focusable on its own.
              // dnd-kit's pickup instructions first, then where the song came
              // from and what "unverified" means — appended, never replacing
              aria-describedby={
                // the visible source line, when shown, says where it came from;
                // the hidden one then only adds what "unverified" means
                [
                  editable ? attributes["aria-describedby"] : null,
                  sourceShown && !unsure ? sourceId : null,
                  provenance && !sourceShown && !unsure ? descId : null,
                  unsure ? unsureId : null,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              aria-label={`${t.artist} — ${shown}${
                t.resolved ? "" : ", not confirmed on Spotify"
              }${fresh ? ", new" : ""} (opens Spotify)`}
              title={listedAs(t.title, t.artist)}
              onClick={openSong}
            >
              {t.artist} — {shown}
            </a>
          )}
          {/* what the last refine changed, said on the row itself. In the
              card's own ink, like the track number. aria-hidden: the song
              link's label says it on a mixtape; a jam row's title is plain
              text, so there the tag is read as it stands. */}
          {fresh && (
            <span
              className="fresh-tag"
              style={{ color: accentInk }}
              aria-hidden={jam ? undefined : true}
            >
              new
            </span>
          )}
          {/* Spotify didn't confirm it: said on the title's line, a stamp
              beside the title like NEW (2026-11-29, panel round 3 L3). It
              sat under the note in faint 11px mono, below the fold of its
              own row, so the row read as a song with a missing cover. Above
              the link's overlay so its tooltip shows; a click on it still
              opens the song, as the tooltip promises. On a jam card it is
              only a label: its sole link would be one nobody was told about.
              aria-hidden on a mixtape: the link's label and description say
              it there. */}
          {/* a mixtape row says it in its "wasn't sure" block below
              (2026-11-30): a stamp here and the block said it twice */}
          {jam && !t.resolved && (
            <span className="unverified" title={UNVERIFIED_JAM_TITLE}>
              not on Spotify
            </span>
          )}
        </div>
        {jam && (
          <div className="jam-artist-line">
            <span className="jam-artist">{t.artist}</span>
            {swapButton}
          </div>
        )}
        <div className="track-note">{t.note}</div>
        {/* the song's source, on the row itself while "How it was made" is
            open: no hover needed (NN/g; Kambhamettu et al. CHI '26). Not
            while a refine is replacing the row: that line is about the old song */}
        {sourceLine && !incoming && !unsure && (
          <div {...fold("track-source")}>
            <div className="track-fold-inner">
              <div id={sourceId} className="track-source-text">
                {/* the short fixed parts ("Spotify's top result") kept whole, so
                    a wrap falls between parts ("Spotify's top / result" read as
                    broken); a quoted query may wrap, or a phone's row overflows */}
                {sourceLine.split(" · ").map((part, i) => (
                  <Fragment key={i}>
                    {i > 0 && " · "}
                    <span className={part.includes("“") || part.length > 32 ? undefined : "track-source-part"}>{part}</span>
                  </Fragment>
                ))}
              </div>
            </div>
          </div>
        )}
        {/* before → after on the row itself (2026-11-29): a "new" tag said
            something changed but not from what, and the song it replaced
            was gone from the screen. One quiet line under the note, cut
            short with an ellipsis so a phone's row grows by one line at
            most. Read as it stands: the link's label says "new", this says
            what it was. Hidden while a refine is replacing the row again. */}
        {was && !incoming && (
          <div className="track-was">
            was: {was.artist} — {nameOf(was)}
          </div>
        )}
        {jam && incomingLine}
        {/* "It wasn't sure" (2026-11-30, inspector plan item 8): one block,
            always shown, not only with "How it was made" open. What was
            checked in one line; with the section open, the source line
            under it (songOrigin's own words, e.g. "The search result it
            cited didn't match"); then the choice right there: replace it,
            or keep it, which is what Save already does (SAVE 7 OF 8 leaves
            it off). Above the title link's overlay, so a click on it never
            opens Spotify. Not while a refine is replacing the row: the
            "Being replaced…" line says what is happening to it. */}
        {unsure && !incoming && (
          <div id={unsureId} className="track-unsure">
            <p className="track-unsure-line">
              <span className="track-unsure-mark" aria-hidden>?</span>
              {UNSURE_CHECKED}
            </p>
            {sourceLine && (
              <div {...fold("track-unsure-fold")}>
                <div className="track-fold-inner">
                  <p className="track-unsure-source">{sourceLine}.</p>
                </div>
              </div>
            )}
            {editable ? (
              <div className="track-unsure-choice">
                {swapButton}
                <span className="track-unsure-keep">{UNSURE_KEEP}</span>
              </div>
            ) : (
              <p className="track-unsure-keep">{UNSURE_KEPT}</p>
            )}
          </div>
        )}
        {/* under the note, as podcast apps put an episode's actions: beside
            the title it squeezed a phone's song name onto three lines */}
        {!jam && (incomingLine || (!unsure && swapButton))}
        {/* an unsure row's block says where it stands; this would say it twice */}
        {!jam && provenance && !sourceShown && !unsure && (
          <span id={descId} className="vh">
            {`Where it came from: ${provenance}.`}
          </span>
        )}
      </div>
      {/* a jam card's links, resolved or not: search pages on the sites
          musicians use (jamLinks.ts), built from the curator's own artist
          and title, plus Listen on Spotify for a verified track. The row's
          only links, so each says where it goes (↗ = a new tab; the site in
          its tooltip and accessible name). ph-no-capture: autocapture
          would record the href, which holds the artist and title;
          jam_link_opened carries the site only. The presses stay out of
          the row's drag, like the replace button's. */}
      {jam && (
        <nav
          className="jam-links ph-no-capture"
          aria-label={`Links for ${title}`}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {jamLinks(t).map((l) => (
            <a
              key={l.site}
              className={"jam-chip" + (l.site === "chords" ? " jam-chip--main" : "")}
              href={l.url}
              target="_blank"
              rel="noopener noreferrer"
              draggable={false}
              title={`${l.label} on ${l.siteName}`}
              aria-label={`${l.label} for ${title} by ${t.artist} on ${l.siteName} (opens in a new tab)`}
              onClick={() => {
                noteOutboundLink();
                track("jam_link_opened", { site: l.site });
                onOpenLink();
              }}
            >
              {l.label}
              <span aria-hidden className="jam-chip-arrow">↗</span>
            </a>
          ))}
          {/* the verified song itself; the same hand-off as a mixtape's
              row link (app on desktop, Spotify's page on a phone), and no
              jam_link_opened: it is not one of the jam sites */}
          {t.resolved && t.spotifyUrl && (
            <a
              className="jam-chip"
              href={t.spotifyUrl}
              target="_blank"
              rel="noopener noreferrer"
              draggable={false}
              title="Listen on Spotify"
              aria-label={`Listen to ${title} by ${t.artist} on Spotify (opens in a new tab)`}
              onClick={(e) => {
                noteOutboundLink();
                onOpenLink();
                followSpotifyLink(e, t.spotifyUrl!);
              }}
            >
              Listen
              <span aria-hidden className="jam-chip-arrow">↗</span>
            </a>
          )}
        </nav>
      )}
    </li>
  );
}
