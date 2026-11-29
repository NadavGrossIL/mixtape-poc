import { type ReactNode } from "react";
import SpotifyMark from "./SpotifyMark";

// The save button in its sticky dock, and the one line under it that says
// what the button makes. Presentational: the save run lives in useSave.
//
// 2026-11-29 (design spec §G): the note under the button said "not on
// Spotify yet — no login needed: we make the playlist, you tap + in Spotify
// to keep it" in every state, and a second note repeated that unverified
// songs stay off — which the card's own legend and the button's "SAVE 7 OF 8"
// already say. Now one idle line: what the press makes, for a guest or a
// connected account. `note: "hidden"` keeps its height but not its words
// (a refine or a save in flight: the refine box under it must not jump
// under the pointer); `note: "none"` takes it out (a save notice stands in
// its place).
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
  note?: "shown" | "hidden" | "none";
}) {
  const unverified = total - verified;
  // null until /auth/status answers: a restored card is on screen before it,
  // and a connected visitor mustn't be told about a public playlist
  const line =
    loggedIn === true
      ? "Saves straight to your Spotify library."
      : loggedIn === false
        ? "Makes a public Spotify playlist — tap + in Spotify to keep it."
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
              ? unverified === 0
                ? "Save to Spotify & share"
                : `Save ${verified} of ${total} to Spotify & share`
              : unverified === 0
                ? "SAVE AS A SPOTIFY PLAYLIST"
                : `SAVE ${verified} OF ${total} SONGS TO SPOTIFY`}
        </button>
      </div>
      {/* under the button it explains, before a jam card's share button */}
      {note !== "none" && (
        <div
          className={"save-note save-idle" + (note === "hidden" ? " save-idle--hidden" : "")}
          aria-hidden={note === "hidden" ? true : undefined}
        >
          {line}
        </div>
      )}
      {extra}
    </>
  );
}
