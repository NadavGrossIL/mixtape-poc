import { useEffect } from "react";
import { isHandingOff } from "../spotifyLink";

// The browser's "Leave site?" prompt while `unsaved` is true. App computes
// `unsaved` (a card on screen, no playlist pressed from it) and also uses it
// for the start-over confirm.
//
// A card is a draft until it's saved: it lives only in this tab, and it is
// easy to take for a playlist that already exists. So leaving with an
// unsaved card asks first. The prompt's wording can't be set.
export default function useUnsavedCardGuard(unsavedCard: boolean) {
  useEffect(() => {
    if (!unsavedCard) return;
    const warn = (e: BeforeUnloadEvent) => {
      // a song opening in the Spotify app, or a jam link a webview opens in
      // this tab (Back restores the card): not leaving
      if (isHandingOff()) return;
      e.preventDefault();
      e.returnValue = ""; // older Chrome/Safari need it set to show the prompt
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsavedCard]);
}
