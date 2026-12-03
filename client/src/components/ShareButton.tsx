import { useId, useRef, useState, type KeyboardEvent, type ToggleEvent } from "react";
import { flushSync } from "react-dom";
import useFlash from "../hooks/useFlash";
import {
  playlistLinkFor,
  shareMessage,
  shareOptions,
  shareViaSheet,
  type ShareOption,
  type ShareOutcome,
} from "../share";
import { track } from "../analytics";

// One share control for every place a mixtape can be shared from: the
// pressed card, its share page, and the "your mixtapes" / "fresh off the
// press" rows. It sends one message (share.ts shareMessage): the playlist's
// Spotify link, "made with Mixtape", and an invitation to make your own.
//
// A phone's own share sheet where there is one: it already lists WhatsApp,
// Messages, Instagram and Copy, so nothing of ours goes in front of it.
// Without one (a laptop), a small menu under the button — WhatsApp, copy
// the message, copy the link, email (share.ts shareOptions). The menu is a
// popover, so it sits in the top layer: the rows' list clips its overflow,
// and a popover also closes itself on Escape or a click outside.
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
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  // the menu's options and listen link, set when it opens
  const [open, setOpen] = useState<{ link: string; options: ShareOption[] } | null>(null);
  // a choice made in the menu, so its closing isn't counted as a dismissal
  const chosen = useRef(false);
  // the menu was open when this press began: the press outside already
  // closed it (light dismiss), so the click must not open it again
  const wasOpen = useRef(false);

  const report = (outcome: ShareOutcome, link: string, option?: ShareOption["id"]) => {
    track("mixtape_shared", { outcome, where, ...(kind ? { kind } : {}), ...(option ? { option } : {}) });
    onOutcome?.(outcome, link);
  };

  const onShare = async () => {
    if (wasOpen.current) return;
    const link =
      typeof url === "function"
        ? await url()
        : (url ?? playlistLinkFor(spotifyUrl ?? ""));
    if (!link) return;
    const message = shareMessage({ title, listenUrl: link, origin: window.location.origin });
    const sheet = await shareViaSheet(message, navigator.share ? navigator.share.bind(navigator) : undefined);
    // "shared" / "dismissed": the sheet was the feedback — nothing to report
    if (sheet !== "unavailable") return report(sheet, link);
    // rendered before it is shown, so it can be measured and focused
    flushSync(() => setOpen({ link, options: shareOptions(message, link) }));
    showMenu();
  };

  // Under the button, right edges aligned, kept on screen; above it when
  // there's no room below. Fixed, so a scroll or resize closes it (onToggle).
  const showMenu = () => {
    const el = menu.current;
    const anchor = button.current;
    if (!el || !anchor) return;
    chosen.current = false;
    el.showPopover();
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
    const below = r.bottom + 6;
    const top = below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : below;
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  };

  const close = () => menu.current?.hidePopover();

  const onToggle = (e: ToggleEvent<HTMLDivElement>) => {
    if (e.newState === "open") {
      window.addEventListener("scroll", close, { once: true, passive: true });
      window.addEventListener("resize", close, { once: true });
      return;
    }
    window.removeEventListener("scroll", close);
    window.removeEventListener("resize", close);
    if (!chosen.current && open) report("dismissed", open.link);
    setOpen(null);
    button.current?.focus();
  };

  const choose = async (option: ShareOption) => {
    if (!open) return;
    chosen.current = true;
    const link = open.link;
    close();
    if ("href" in option) return report(option.id === "email" ? "email" : "whatsapp", link, option.id);
    try {
      await navigator.clipboard.writeText(option.copy);
      report("copied", link, option.id);
      flashCopied();
      announce?.(option.id === "copy-link" ? "Link copied." : "Message copied — paste it to share.");
    } catch {
      // The clipboard can refuse (permissions, insecure context); the button
      // reports it rather than throwing into React's click handler.
      report("failed", link, option.id);
      announce?.("Couldn't copy — select it by hand.");
    }
  };

  // Arrow keys move between the options, as in any menu
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = (at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={className}
        aria-label={ariaLabel ?? `Share ${title}`}
        aria-haspopup="menu"
        aria-expanded={open ? true : undefined}
        aria-controls={open ? menuId : undefined}
        onPointerDown={() => {
          wasOpen.current = !!open;
        }}
        onClick={() => {
          void onShare();
          wasOpen.current = false;
        }}
        disabled={disabled}
      >
        {/* the label is the feedback; aria-live so a screen reader hears it */}
        <span aria-live="polite">{copied ? "copied ✓" : label}</span>
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="menu"
        aria-label={`Share ${title} via`}
        className="share-menu"
        onToggle={onToggle}
        onKeyDown={onMenuKey}
      >
        {open?.options.map((o) =>
          "href" in o ? (
            <a
              key={o.id}
              role="menuitem"
              className="share-menu-item"
              href={o.href}
              target={o.id === "whatsapp" ? "_blank" : undefined}
              rel="noopener noreferrer"
              onClick={() => void choose(o)}
            >
              {o.label}
            </a>
          ) : (
            <button key={o.id} type="button" role="menuitem" className="share-menu-item" onClick={() => void choose(o)}>
              {o.label}
            </button>
          ),
        )}
      </div>
    </>
  );
}
