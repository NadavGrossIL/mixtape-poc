import { useEffect, useRef, useState } from "react";
import useFlash from "../hooks/useFlash";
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
// On mount it brings itself into view with focus on OPEN IN SPOTIFY.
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
  const [said, say] = useFlash();
  const pressedRef = useRef<HTMLDivElement | null>(null);
  const pressedOpenRef = useRef<HTMLAnchorElement | null>(null);

  // This mounts when a save lands: the save button goes and this block comes
  // in under the card, on a phone below the fold. Bring it up, with the focus
  // on its one action, or nothing says that the save worked.
  const [justSaved] = useState(arrived); // as it was on mount
  useEffect(() => {
    if (justSaved && pressedRef.current && pressedOpenRef.current) {
      bringIntoView(pressedRef.current, pressedOpenRef.current);
    }
  }, [justSaved]);

  // Clipboard feedback is the button's own label for a beat, not a toast.
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      say("copied ✓");
      announce("Song list copied.");
    } catch {
      say("couldn't copy");
      announce("Couldn't copy the song list.");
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
        onClick={(e) => {
          track("playlist_opened");
          followSpotifyLink(e, playlistUrl);
        }}
      >
        <SpotifyMark />
        OPEN IN SPOTIFY
        <span className="vh"> (opens a new tab)</span>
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
        ariaLabel={card.mode === "jam" ? "Share the set" : "Share this mixtape"}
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
          onClick={() => copyText(trackListText(card.tracks))}
        >
          {said ?? "copy song list"}
        </button>
      </details>
    </div>
  );
}
