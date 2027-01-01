import { type ReactNode } from "react";
import SpotifyMark from "./SpotifyMark";

// The save button in its sticky dock, and the one line under it that says
// what the button makes. Presentational: the save run lives in useSave.
//
// The line doesn't say that unconfirmed songs stay off: the song's own row
// and the button's "SAVE 7 OF 8" already do. It stays up while a refine or
// the save runs, because blanking it would leave a hole under the button;
// `note: "none"` takes it out (a save notice stands in its place).
//
// On a jam card the button says both things the press does — save, and the
// share page it makes — and `extra` (the share-without-saving button) sits
// right under the dock. A mixtape passes neither.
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
  note = "shown",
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
  note?: "shown" | "none";
}) {
  const unverified = total - verified;
  // null until /auth/status answers: a restored card is on screen before it,
  // and a connected visitor mustn't be told about a public playlist
  const line =
    loggedIn === true
      ? "Saves straight to your Spotify library."
      : loggedIn === false
        ? "Makes a public playlist — tap + in Spotify to keep it."
        : "";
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
              ? // capitals like every other press button
                unverified === 0
                ? "SAVE TO SPOTIFY & SHARE"
                : `SAVE ${verified} OF ${total} TO SPOTIFY & SHARE`
              : unverified === 0
                ? // one name for the action: Save → Saving → Saved to Spotify;
                  // the line under it says "public playlist"
                  "SAVE TO SPOTIFY"
                : `SAVE ${verified} OF ${total} SONGS TO SPOTIFY`}
        </button>
      </div>
      {/* under the button it explains, before a jam card's share button */}
      {note !== "none" && <div className="save-note save-idle">{line}</div>}
      {extra}
    </>
  );
}
