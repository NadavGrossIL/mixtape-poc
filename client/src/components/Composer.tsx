import { type RefObject, useEffect, useId, useLayoutEffect } from "react";
import SeedToken from "./SeedToken";
import { type Playlist } from "../types";

// The composer card: the armed-seed token, the prompt box, and
// the control row (seed trigger, MAKE THE MIXTAPE / STOP). Presentational:
// the prompt, the seed and the run all live in App and arrive as props.

// One static placeholder that names the three prompt axes and stops there:
// the example chips carry the "what can I type" teaching, so the box itself
// holds still — a fifth example here read as a twin of the 2am-drive chip.
// A second variant takes over when a seed playlist is armed — the prompt is
// optional in that mode and the placeholder is where that contract is stated.
const PLACEHOLDER = "a mood, a moment, an era…";
const SEEDED_PLACEHOLDER =
  "optional: add a twist — “more instrumental, nothing in english…”";

// Autofocus the prompt only where a blinking cursor is the cheapest "act
// here" signal and costs nothing: a pointer device. On a phone it would raise
// the keyboard over the example chips before the visitor has read them.
const AUTOFOCUS_PROMPT =
  typeof window !== "undefined" && !!window.matchMedia?.("(hover: hover)").matches;

// The prompt box grows with what is in it, the way chat prompt boxes do
// (Claude.ai, ChatGPT, Gemini): it starts at two lines, gains a line as the
// text wraps, and stops at the CSS max-height (a share of the screen, so
// MAKE THE MIXTAPE is never pushed off a phone), scrolling inside after
// that. It was a fixed three rows, and on a phone a long prompt was cut
// mid-line with nothing saying there was more. Measured from scrollHeight
// after collapsing to "auto", so it shrinks again when text is deleted; a
// chip's prompt arrives through `prompt`, so it sizes the box too.
//
// Not while the box is hidden (a laptop's run hides the composer,
// composer.css): there scrollHeight is 0, and the box would come back 0px tall.
function fitToContent(el: HTMLTextAreaElement | null) {
  if (!el || !el.getClientRects().length) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

interface ComposerProps {
  prompt: string;
  onPromptChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  loading: boolean;
  seed: Playlist | null;
  onClearSeed: () => void;
  showSeedEntry: boolean;
  seedOpen: boolean;
  onToggleSeed: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  // the seed trigger, so the picker can hand focus back when it closes
  seedEntryRef: RefObject<HTMLButtonElement | null>;
  // the Mixtape · Jam toggle, shown only when the server offers jam mode
  jamOffered: boolean;
  jam: boolean;
  onJamChange: (jam: boolean) => void;
  // the primary button's words when not running (2026-11-29): the halted
  // screen's "TRY AGAIN" while the text is what was sent
  submitLabel?: string;
  // focus the box on mount; default: on a pointer device (above). The halted
  // panel passes false, so its remount doesn't pull focus off the Notice.
  autoFocus?: boolean;
  // `done` arrived and the card is being put down: the run is over, so STOP
  // is gone, not left there doing nothing (2026-11-29, S2: on a phone and in
  // a jam run this was the one STOP, and it was live while doing nothing)
  finishing?: boolean;
}

export default function Composer({
  prompt,
  onPromptChange,
  onSubmit,
  onStop,
  loading,
  seed,
  onClearSeed,
  showSeedEntry,
  seedOpen,
  onToggleSeed,
  inputRef,
  seedEntryRef,
  jamOffered,
  jam,
  onJamChange,
  submitLabel = "MAKE THE MIXTAPE",
  autoFocus = AUTOFOCUS_PROMPT,
  finishing = false,
}: ComposerProps) {
  const hintId = useId();
  // `loading` too: the box shows again when a laptop's run ends
  useLayoutEffect(() => fitToContent(inputRef.current), [prompt, seed, loading, inputRef]);
  // a rotated phone or resized window rewraps the text
  useEffect(() => {
    const refit = () => fitToContent(inputRef.current);
    window.addEventListener("resize", refit);
    return () => window.removeEventListener("resize", refit);
  }, [inputRef]);

  return (
    <div className="composer">
      {/* armed seed: a removable token docked to the prompt box.
          The box visibly "contains something", which is also what
          makes an empty textarea read as legitimate. */}
      {seed && <SeedToken seed={seed} onClear={onClearSeed} />}
      <div className="prompt-wrap">
        <textarea
          ref={inputRef}
          autoFocus={autoFocus}
          value={prompt}
          onChange={(e) => onPromptChange(e.target.value)}
          onKeyDown={(e) => {
            // not while an IME is composing: that Enter confirms
            // the composition, and Safari reports it as a plain
            // Enter — it spent a generation on a half-typed prompt
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onSubmit();
            }
          }}
          placeholder={seed ? SEEDED_PLACEHOLDER : PLACEHOLDER}
          rows={2}
          className="prompt-input"
          aria-label="Playlist prompt"
        />
      </div>
      {/* While a laptop's run goes the whole composer is hidden (not
          unmounted, composer.css): STOP is in the run panel's status row and
          the prompt is printed on the sleeve. The header-band line that
          repeated the prompt there is gone (2026-11-29). */}
      {/* the card's control row: attached-context trigger on the
          left, the one primary action on the right */}
      <div className="composer-bar">
        {showSeedEntry ? (
          <button
            ref={seedEntryRef}
            type="button"
            className="seed-entry"
            aria-expanded={seedOpen}
            onClick={onToggleSeed}
          >
            {/* the + turns into a × while the picker is open: the same
                button closes it, and now it says so */}
            <span className="seed-entry-mark" aria-hidden>
              +
            </span>{" "}
            start from a playlist
          </button>
        ) : (
          <span aria-hidden />
        )}
        {loading && finishing ? (
          <span className="composer-done" role="status">
            done — checking on Spotify
          </span>
        ) : (
          <button
            onClick={loading ? onStop : () => onSubmit()}
            className="btn-press"
          >
            {loading ? "STOP" : submitLabel}
          </button>
        )}
      </div>
      {/* Mixtape · Jam: two buttons, one pressed. A jam set is songs to
          play together, each row linking to chords, tabs and lyrics. */}
      {/* labelled in words (R4: on the halted screen it sat under TRY AGAIN
          with nothing saying what it switched) */}
      {/* 2026-11-29: "make a Mixtape Jam" didn't say what Jam makes. The
          second option names the thing ("Jam set") and one quiet line beside
          the pair says what the pressed one is for — on a phone it wraps to
          one line under them, never more */}
      {jamOffered && (
        <div className="mode-toggle" role="group" aria-label="What to make" aria-describedby={hintId}>
          <span className="mode-toggle-label" aria-hidden>
            Make a
          </span>
          <button
            type="button"
            aria-pressed={!jam}
            disabled={loading}
            onClick={() => onJamChange(false)}
          >
            Mixtape
          </button>
          <button
            type="button"
            aria-pressed={jam}
            disabled={loading}
            onClick={() => onJamChange(true)}
          >
            Jam set
          </button>
          <span className="mode-toggle-hint" id={hintId}>
            {jam ? "— songs to play together, with chords" : "— songs to listen to"}
          </span>
        </div>
      )}
    </div>
  );
}
