import { useState } from "react";
import useFlash from "../hooks/useFlash";
import { shareOrCopy, shareUrlFor } from "../share";
import { SHARE_LINK_BY_HAND } from "../messages";
import { type MixCard } from "../types";
import { track } from "../analytics";
import Notice from "./Notice";

// One share control for every place a mixtape can be shared from: the
// pressed card, its share page, and the "your mixtapes" / "fresh off the
// press" rows. It always sends the mixtape's own page (/m/<id>), never the
// bare Spotify link, so the friend sees the card. Native share sheet where
// there is one, else a copied link; the decision lives in share.ts.
//
// The link is either derived from the pressed playlist (`spotifyUrl`) or
// given directly (`url`) — a jam set shared without saving has no playlist,
// so its page link comes from POST /api/share, fetched on the tap: then `url`
// is a function, and null from it means the caller has already shown why.
//
// When neither the sheet nor the clipboard takes the link, it is written out
// under the button. A shelf row has no room for that and says so in its label.
export default function ShareButton({
  title,
  spotifyUrl,
  url,
  kind,
  card,
  where,
  className,
  label = "share",
  ariaLabel,
  announce,
  disabled,
}: {
  title: string;
  spotifyUrl?: string;
  url?: string | (() => Promise<string | null>);
  // "set": a jam set shared without saving — rides on the share event
  kind?: "set";
  // the card on screen, when it can still change: a link written out for one
  // card goes when another takes its place
  card?: MixCard;
  where: "pressed" | "page" | "recent" | "latest" | "card";
  className: string;
  label?: string;
  ariaLabel?: string;
  announce?: (line: string) => void;
  disabled?: boolean;
}) {
  const [said, say] = useFlash();
  const [byHand, setByHand] = useState<{ link: string; card?: MixCard } | null>(null);
  const inRow = where === "recent" || where === "latest";
  const onShare = async () => {
    const link =
      typeof url === "function"
        ? await url()
        : (url ?? shareUrlFor(spotifyUrl ?? "", window.location.origin));
    if (!link) return;
    const outcome = await shareOrCopy(
      { title, url: link },
      {
        share: navigator.share ? navigator.share.bind(navigator) : undefined,
        copy: (t) => navigator.clipboard.writeText(t),
      },
    );
    track("mixtape_shared", kind ? { outcome, where, kind } : { outcome, where });
    setByHand(outcome === "failed" && !inRow ? { link, card } : null);
    if (outcome === "copied") {
      say("link copied ✓");
      announce?.("Link copied.");
    } else if (outcome === "failed") {
      if (inRow) say("couldn't copy");
      else announce?.(SHARE_LINK_BY_HAND.title);
    }
    // "shared" / "dismissed": the sheet was the feedback — nothing to report
  };
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={ariaLabel ?? `Share ${title}`}
        onClick={onShare}
        disabled={disabled}
      >
        {/* the label is the feedback; aria-live so a screen reader hears it */}
        <span aria-live="polite">{said ?? label}</span>
      </button>
      {byHand && byHand.card === card && (
        <Notice
          {...SHARE_LINK_BY_HAND}
          className="share-notice share-link"
          actions={<a href={byHand.link}>{byHand.link}</a>}
        />
      )}
    </>
  );
}
