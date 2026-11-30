import { useEffect, useRef, useState } from "react";
import SpotifyMark from "./SpotifyMark";
import { followSpotifyLink } from "../spotifyLink";
import ShareButton from "./ShareButton";
import { trackListText } from "../card";
import { bringIntoView } from "../bringIntoView";
import { type MixCard } from "../types";
import { track } from "../analytics";
import Notice from "./Notice";
import { savedNotice } from "../messages";

// What replaces the save button once the playlist exists: OPEN IN SPOTIFY,
// the share button (ShareButton.tsx), and the editable-copy details with "copy song list".
// It owns the song list's "copied ✓" label state and its clipboard handler, and on
// mount brings itself into view with focus on OPEN IN SPOTIFY.
//
// `copied` is local because every reset it used to get in App ("make
// another one", a new run) also cleared the playlist URL, which unmounts
// this panel: unmounting is the reset.
export default function PressedPanel({
  playlistUrl,
  savedToLibrary,
  card,
  announce,
  arrived = true,
}: {
  playlistUrl: string;
  savedToLibrary: boolean;
  card: MixCard;
  announce: (line: string) => void;
  // false when the press happened before a reload or Back (the card was
  // restored already saved, currentCard.ts): no scroll, no focus move
  arrived?: boolean;
}) {
  const [copied, setCopied] = useState<"tracks" | null>(null);
  const pressedRef = useRef<HTMLDivElement | null>(null);
  const pressedOpenRef = useRef<HTMLAnchorElement | null>(null);

  // A save that worked unmounts the sticky save button and mounts the
  // OPEN IN SPOTIFY block in the page's flow, under the card — on a phone,
  // below the fold, so the button just vanished and nothing said it worked.
  // Bring the block up and put focus on its one action.
  //
  // A mount effect, replacing App's effect on [playlistUrl]. Same trigger:
  // this panel renders exactly while a card is up and playlistUrl is set,
  // playlistUrl only ever turns non-null in useSave's save (from the save
  // button, which only exists while it is null, and with a card up that
  // can't be cleared mid-save), and it never changes from one URL to
  // another. So this mounts exactly when a save just landed, which is when
  // the old effect found its refs set. Mount-only is safe because there is
  // no StrictMode (main.tsx); under it this would run twice.
  useEffect(() => {
    if (arrived && pressedRef.current && pressedOpenRef.current) {
      bringIntoView(pressedRef.current, pressedOpenRef.current);
    }
  }, []);

  // Clipboard feedback is the button's own label for a beat, not a toast.
  const copyText = async (text: string, what: "tracks") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      announce("Song list copied.");
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 1800);
    } catch {
      announce("Couldn't copy — select it by hand.");
    }
  };

  return (
    <div className="pressed" ref={pressedRef}>
      {/* the one primary action after pressing: open it. The https
          href stays in the DOM (copy, middle-click, no-app fallback);
          a desktop click hands off to the installed app, a phone
          tap lets the anchor navigate (see spotifyLink.ts). */}
      <a
        ref={pressedOpenRef}
        href={playlistUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="btn-press pressed-open"
        aria-label="Open this mixtape in Spotify"
        onClick={(e) => {
          track("playlist_opened");
          followSpotifyLink(e, playlistUrl);
        }}
      >
        <SpotifyMark />
        OPEN IN SPOTIFY
      </a>
      {/* what happened, in the one message style (2026-11-29, panel round 3
          L2: it was a plain "✓ Saved…" line, a style of its own). Announced
          by useSave; it never takes focus — OPEN IN SPOTIFY has it. */}
      <Notice {...savedNotice(savedToLibrary)} className="pressed-note" />
      {/* share sits right under open, as a full-width button: it was a
          small ghost button and people didn't find it. It sends the
          mixtape's own page (/m/<id>), not the Spotify link. */}
      <ShareButton
        title={card.title}
        spotifyUrl={playlistUrl}
        where="pressed"
        className="btn-share pressed-share"
        // capitals like every other press button (L4, 2026-11-29)
        label={card.mode === "jam" ? "SHARE THE SET" : "SHARE THIS MIXTAPE"}
        ariaLabel={card.mode === "jam" ? "Share this set" : "Share this mixtape"}
        announce={announce}
      />
      {/* no embedded player here (removed 2026-09-08): it repeated
          the track list above, ran 352px tall on a phone, and its
          one unique control — the save heart — needs a Spotify
          cookie inside a cross-site iframe, which Safari and iOS
          block. OPEN IN SPOTIFY is the listen action. */}
      <details className="pressed-mine">
        <summary>want your own editable copy?</summary>
        <p>
          Tapping + follows Mixtape’s playlist. To make one you can edit:
          in Spotify, open it → ⋯ → <b>Add to other playlist</b> →{" "}
          <b>New playlist</b>. Or copy the tracks and build it anywhere.
        </p>
        <button
          type="button"
          className="btn-ghost"
          onClick={() => copyText(trackListText(card.tracks), "tracks")}
        >
          {copied === "tracks" ? "copied ✓" : "copy song list"}
        </button>
      </details>
    </div>
  );
}
