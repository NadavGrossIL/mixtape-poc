import useFlash from "../hooks/useFlash";
import { playlistLinkFor, shareMessage, shareOrCopy, type ShareOutcome } from "../share";
import { track } from "../analytics";

// One share control for every place a mixtape can be shared from: the
// pressed card, its share page, and the "your mixtapes" / "fresh off the
// press" rows. It sends one message (share.ts shareMessage): the playlist's
// Spotify link, "made with Mixtape", and an invitation to make your own.
// Native share sheet where there is one (WhatsApp is in it on a phone),
// else WhatsApp in a new tab, else the message copied; the decision lives
// in share.ts.
//
// The listen link is either the pressed playlist (`spotifyUrl`) or given
// directly (`url`) — a jam set shared without saving has no playlist, so its
// page link comes from POST /api/share, fetched on the tap: then `url` is a
// function, and null from it means the caller has already shown why.
export default function ShareButton({
  title,
  spotifyUrl,
  url,
  kind,
  where,
  className,
  label = "share",
  ariaLabel,
  announce,
  disabled,
  onOutcome,
}: {
  title: string;
  spotifyUrl?: string;
  url?: string | (() => Promise<string | null>);
  // "set": a jam set shared without saving — rides on the share event
  kind?: "set";
  where: "pressed" | "page" | "recent" | "latest" | "card";
  className: string;
  label?: string;
  ariaLabel?: string;
  announce?: (line: string) => void;
  disabled?: boolean;
  onOutcome?: (outcome: ShareOutcome, url: string) => void;
}) {
  const [copied, flashCopied] = useFlash();
  const onShare = async () => {
    const link =
      typeof url === "function"
        ? await url()
        : (url ?? playlistLinkFor(spotifyUrl ?? ""));
    if (!link) return;
    const outcome = await shareOrCopy(
      shareMessage({ title, listenUrl: link, origin: window.location.origin }),
      {
        share: navigator.share ? navigator.share.bind(navigator) : undefined,
        // noopener makes window.open answer null even when it opened, so
        // the opener is cut by hand instead
        openWhatsApp: (u) => {
          const w = window.open(u, "_blank");
          if (!w) return false;
          w.opener = null;
          return true;
        },
        copy: (t) => navigator.clipboard.writeText(t),
      },
    );
    track("mixtape_shared", kind ? { outcome, where, kind } : { outcome, where });
    onOutcome?.(outcome, link);
    if (outcome === "copied") {
      flashCopied();
      announce?.("Message copied — paste it to share.");
    } else if (outcome === "failed") {
      announce?.("Couldn't copy — select it by hand.");
    }
    // "shared" / "dismissed" / "whatsapp": the sheet or the WhatsApp tab
    // was the feedback — nothing to report
  };
  return (
    <button
      type="button"
      className={className}
      aria-label={ariaLabel ?? `Share ${title}`}
      onClick={onShare}
      disabled={disabled}
    >
      {/* the label is the feedback; aria-live so a screen reader hears it */}
      <span aria-live="polite">{copied ? "copied ✓" : label}</span>
    </button>
  );
}
