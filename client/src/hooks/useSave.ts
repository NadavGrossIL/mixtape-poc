import { useReducer } from "react";
import { type MixCard, type SaveStreamEvent } from "../types";
import { readSSE } from "../sse";
import { isNetworkFailure } from "../failures";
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

  // the one way a failure reaches the screen: worded by messages.ts, and
  // announced once (Notice has no live role)
  const fail = (f: SaveFailure) => {
    const notice = saveNotice(f, { limited: true });
    dispatch({ type: "failed", error: notice });
    announce(notice.title + (notice.body ? " " + notice.body : ""));
  };

  const save = async () => {
    if (!card || state.saving) return;
    const pressedTake = take;
    const uris = card.tracks.filter((t) => t.resolved).map((t) => t.spotifyUri);
    if (!uris.length) {
      fail({ kind: "no-verified" });
      return;
    }
    dispatch({ type: "started" });
    track("save_requested", { tracks: uris.length });
    // whether the create request was sent: after it, a lost connection can't
    // say whether a playlist exists (messages.ts words the two apart)
    let created = false;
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
          created: false,
        });
        return;
      }
      // widened initializers: the assignments happen inside the readSSE
      // callback, which TS's control-flow analysis can't see
      let url = null as string | null;
      let saved = false;
      await readSSE<SaveStreamEvent>(response, (event, data) => {
        if (event === "creating") {
          created = true;
          dispatch({ type: "stage", stage: "CREATING PLAYLIST…" });
        } else if (event === "adding") dispatch({ type: "stage", stage: `ADDING ${data?.count} SONGS…` });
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
            created,
          };
        }
      });
      if (streamFailure) {
        track("save_failed", { capped: streamFailure.code === "quota" });
        fail(streamFailure);
        return;
      }
      // no `done` and no `error`: the stream was cut
      if (!url) {
        track("save_failed", { capped: false });
        fail({ kind: "dropped", created });
        return;
      }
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
      // the connection died (no `error` event could arrive), or a bug of
      // ours; either way the visitor is told only what is known: whether
      // the create request had been sent
      track("save_failed", { capped: false });
      if (!isNetworkFailure(e, navigator.onLine)) console.error(e);
      fail({ kind: "dropped", created });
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
