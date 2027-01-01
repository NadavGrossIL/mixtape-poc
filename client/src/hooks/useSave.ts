import { useReducer, useState } from "react";
import { type MixCard, type SaveStreamEvent } from "../types";
import { verifiedUris } from "../card";
import { StreamDroppedError, readSSE } from "../sse";
import { classifyRunFailure } from "../runFailure";
import { saveNotice, type SaveFailure } from "../messages";
import { saveIdle, saveRun } from "../saveRun";
import { track } from "../analytics";

// Pressing the card to a Spotify playlist: the save run (its stage label,
// the pressed playlist, its error and failure tick; saveRun.ts). The card
// stays App's: `save` reads this render's card, and `onSaved` is told the
// title and URL once the playlist exists, so App can remember it on this
// browser and refresh the shelf. Generate and "make another one" call
// `reset`.
export default function useSave({
  card,
  take = null,
  connected,
  announce,
  onSaved,
  initialPlaylistUrl = null,
  initialSavedToLibrary = false,
  initialSavedTake = null,
}: {
  card: MixCard | null;
  // the take that card is (App's takes.current): read with the card when
  // the save starts, recorded when it lands, so the record can mark it
  take?: number | null;
  connected: boolean;
  announce: (line: string) => void;
  onSaved: (pressed: { title: string; url: string }) => void;
  // a card restored after Back or a reload that was already pressed
  // (currentCard.ts): its playlist, so it isn't offered for saving again
  initialPlaylistUrl?: string | null;
  initialSavedToLibrary?: boolean;
  initialSavedTake?: number | null;
}) {
  const [state, dispatch] = useReducer(saveRun, {
    ...saveIdle,
    playlistUrl: initialPlaylistUrl,
    savedToLibrary: initialSavedToLibrary,
    savedTake: initialPlaylistUrl ? initialSavedTake : null,
  });

  // A failure is about the card it happened on, so it goes when a refine, an
  // undo or a move puts another card on screen.
  const [cardSeen, setCardSeen] = useState(card);
  if (card !== cardSeen) {
    setCardSeen(card);
    dispatch({ type: "cardChanged" });
  }

  // the one way a failure reaches the screen: worded by messages.ts, and
  // announced once (Notice has no live role)
  const fail = (f: SaveFailure) => {
    const notice = saveNotice(f, { connected });
    dispatch({ type: "failed", error: notice });
    announce(notice.title + (notice.body ? " " + notice.body : ""));
  };

  const save = async () => {
    if (!card || state.saving) return;
    const pressedTake = take;
    const uris = verifiedUris(card.tracks);
    if (!uris.length) {
      fail({ kind: "no-verified" });
      return;
    }
    dispatch({ type: "started" });
    track("save_requested", { tracks: uris.length });
    let streamFailure = null as Extract<SaveFailure, { kind: "failed" }> | null;
    try {
      const response = await fetch("/api/playlist", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        // the vibe line becomes the playlist description; the prompt stays
        // off on purpose: it lands on a public profile, and a prompt can be
        // more personal than intended. `card` is the card on screen, which
        // only picks among the server's own trusted versions of it
        // (server/trustedCards.ts): after an undone refine that rewrote only
        // notes or the accent, the uris can't tell the two apart
        // (2026-11-29). Without its prompt, which nothing there reads.
        body: JSON.stringify({ title: card.title, vibe: card.vibe, uris, card: { ...card, prompt: undefined } }),
      });
      if (!response.ok) {
        const data: {
          error?: string;
          code?: "quota" | "spotify-auth" | "save-failed" | "cap-save";
          playlist?: "none" | "discarded" | "exists";
          playlistUrl?: string | null;
        } = await response.json().catch(() => ({}));
        if (response.status === 429 || data.code === "cap-save") {
          track("save_failed", { capped: true });
          fail({ kind: "cap" });
          return;
        }
        track("save_failed", { capped: data.code === "quota" });
        fail({
          kind: "failed",
          code: data.code,
          playlist: data.playlist,
          playlistUrl: data.playlistUrl,
          message: data.error,
        });
        return;
      }
      // widened initializers: the assignments happen inside the readSSE
      // callback, which TS's control-flow analysis can't see
      let url = null as string | null;
      let saved = false;
      await readSSE<SaveStreamEvent>(response, (event, data) => {
        if (event === "creating") dispatch({ type: "stage", stage: "CREATING PLAYLIST…" });
        else if (event === "adding") dispatch({ type: "stage", stage: `ADDING ${data?.count} SONGS…` });
        else if (event === "done") {
          url = data?.playlistUrl ?? null;
          saved = Boolean(data?.saved);
        } else if (event === "error") {
          streamFailure = {
            kind: "failed",
            code: data?.code,
            playlist: data?.playlist,
            playlistUrl: data?.playlistUrl,
            message: data?.message,
          };
        }
      });
      if (streamFailure) {
        track("save_failed", { capped: streamFailure.code === "quota" });
        fail(streamFailure);
        return;
      }
      if (!url) throw new StreamDroppedError();
      announce(
        saved
          ? "Saved. The playlist is in your Spotify library."
          : "Your playlist is ready. Open it in Spotify and tap plus to add it to your library."
      );
      track("playlist_saved", { tracks: uris.length, saved_to_library: saved });
      dispatch({ type: "succeeded", playlistUrl: url, savedToLibrary: saved, take: pressedTake });
      // remembered here so a guest who didn't tap + can find it again
      onSaved({ title: card.title, url });
    } catch (e) {
      // the connection died, or a bug of ours: neither says whether the
      // playlist was made
      track("save_failed", { capped: false });
      if (classifyRunFailure(e, navigator.onLine).kind === "fault") console.error(e);
      fail({ kind: "dropped" });
    } finally {
      dispatch({ type: "finished" });
    }
  };

  return {
    saving: state.saving,
    stage: state.stage,
    playlistUrl: state.playlistUrl,
    savedToLibrary: state.savedToLibrary,
    savedTake: state.savedTake,
    error: state.error,
    errorTick: state.errorTick,
    save,
    reset: () => dispatch({ type: "reset" }),
  };
}
