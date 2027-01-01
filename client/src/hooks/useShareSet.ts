import { useRef, useState } from "react";
import { type MixCard } from "../types";
import { verifiedUris } from "../card";
import { shareFailureOf, shareNotice, type NoticeContent, type ShareFailure } from "../messages";

// Sharing a jam set without saving it to Spotify: POST /api/share makes its
// page (/m/<23-char id>, server/shares.ts) from the curator's own copy of the
// card, and answers with the link. The link is kept for the card it was made
// for, so a second tap shares at once — a phone can refuse the share sheet
// or the clipboard when a network wait sat between the tap and the share,
// and then the second tap is the one that works. A different card (a
// reorder, a swap, a refine) asks again. A failure is one Notice under the
// button (messages.ts shareNotice), announced once here, since a Notice has no
// live role.
export default function useShareSet({
  card,
  announce = () => {},
}: {
  card: MixCard | null;
  announce?: (line: string) => void;
}) {
  const made = useRef<{ card: MixCard; url: string } | null>(null);
  const [failure, setFailure] = useState<{ card: MixCard | null; notice: NoticeContent } | null>(null);
  const [errorTick, setErrorTick] = useState(0);
  // a failure is about the card it was for, and goes when that changes
  if (failure && failure.card !== card) setFailure(null);

  const fail = (kind: ShareFailure) => {
    const notice = shareNotice(kind);
    setFailure({ card, notice });
    setErrorTick((n) => n + 1);
    announce(notice.title);
  };

  const link = async (): Promise<string | null> => {
    if (!card) return null;
    if (made.current?.card === card) return made.current.url;
    setFailure(null);
    const uris = verifiedUris(card.tracks);
    if (!uris.length) {
      fail("no-songs");
      return null;
    }
    try {
      const response = await fetch("/api/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // `card`: the card on screen, to pick among the server's trusted
        // versions (useSave says why); without its prompt, which nothing
        // there reads
        body: JSON.stringify({ title: card.title, vibe: card.vibe, uris, card: { ...card, prompt: undefined } }),
      });
      const data: { id?: string; code?: string } = await response.json().catch(() => ({}));
      if (!response.ok || !data.id) {
        fail(shareFailureOf(response.status, data.code));
        return null;
      }
      // this page's own origin, not the server's idea of its host: in dev
      // the server sits behind Vite's proxy on another port
      const url = `${window.location.origin}/m/${data.id}`;
      made.current = { card, url };
      return url;
    } catch (e) {
      console.error(e);
      fail("failed");
      return null;
    }
  };

  return { link, error: failure?.notice ?? null, errorTick };
}
