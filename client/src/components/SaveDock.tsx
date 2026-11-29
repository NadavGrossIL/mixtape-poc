import { type ReactNode } from "react";
import SpotifyMark from "./SpotifyMark";

// The save button in its sticky dock, and the notes under it: not on
// Spotify yet, no login needed, and how many unverified songs stay off.
// Presentational: the save run lives in useSave.
//
// On a jam card the button says both things the press does — save, and the
// share page it makes — and `extra` (the share-without-saving button) sits
// right under the dock. A mixtape passes neither and renders as it always did.
export default function SaveDock({
  saving,
  stage,
  verified,
  total,
  disabled,
  loggedIn,
  onSave,
  jam = false,
  extra,
}: {
  saving: boolean;
  stage: string | null;
  verified: number;
  total: number;
  disabled: boolean;
  loggedIn: boolean | null;
  onSave: () => void;
  jam?: boolean;
  extra?: ReactNode;
}) {
  const unverified = total - verified;
  return (
    <>
      {/* the dock: a strip the button rides in, so rows scroll under
          a bar instead of a button floating over a song title */}
      <div className="save-dock">
        <button
          onClick={onSave}
          disabled={disabled}
          className="btn-press press-cta"
        >
          {/* says what the tap does in the visitor's words. It was
              "PRESS IT TO SPOTIFY": the brand verb, which a stranger
              has to decode at the one button that matters most */}
          {!saving && <SpotifyMark />}
          {saving
            ? stage || "SAVING…"
            : jam
              ? unverified === 0
                ? "Save to Spotify & share"
                : `Save ${verified} of ${total} to Spotify & share`
              : unverified === 0
                ? "SAVE AS A SPOTIFY PLAYLIST"
                : `SAVE ${verified} OF ${total} SONGS TO SPOTIFY`}
        </button>
      </div>
      {extra}
      {/* what a stranger wonders at this button: is it on Spotify
          already (no — a card looked like a finished playlist to
          the person who built the app), will it ask for my login.
          Answered here, with the honest number of taps left. */}
      <div className="save-note">
        <b>not on Spotify yet</b>
        {/* false, not null: a restored card is on screen before /auth/status
            answers, and a connected visitor mustn't be told "no login" */}
        {loggedIn === false &&
          " — no login needed: we make the playlist, you tap + in Spotify to keep it"}
      </div>
      {/* the consequence only, not the count (2026-11-29): the card's legend
          says "7 of 8 found on Spotify", the rows say which, and the button
          says "SAVE 7 OF 8"; a fourth count here was noise. The tag's own
          word, so the note points at the rows marked with it. */}
      {unverified > 0 && (
        <div className="save-note">
          {unverified === 1
            ? "the unverified song stays off the playlist\u00a0— Spotify couldn’t confirm it exists"
            : "the unverified songs stay off the playlist\u00a0— Spotify couldn’t confirm they exist"}
        </div>
      )}
    </>
  );
}
