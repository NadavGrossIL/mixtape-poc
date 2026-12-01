import { useEffect, useState } from "react";

// Studio chatter: the rotating flavour line ("thumbing the dividers…"), the
// product's version of an assistant's "thinking…". Cosmetic on purpose: the
// log's lines (and on a laptop's waiting screen the headline above it,
// 2026-11-29) state the step in plain words, and this is the part that
// keeps moving while no song has landed yet, keyed to the stage so it never
// claims a step that isn't happening. It was cut from the generate
// screen for a day as noise (2026-11-21) and put back the same day: the
// owner missed it, and it is the screen's charm. aria-hidden: the live
// region narrates the milestones.
const CHATTER = {
  reading: [
    "reading your liner notes…",
    "decoding the vibe…",
    "warming up the tubes…",
    "tuning the dial…",
    "checking the levels…",
    "sharpening the pencil…",
  ],
  seeding: [
    "dropping the needle on your playlist…",
    "reading the grooves…",
    "taking notes from your crate…",
    "rewinding to track one…",
    "listening for the through-line…",
  ],
  curating: [
    "thumbing the dividers…",
    "flipping past the B-sides…",
    "dusting off a deep cut…",
    "asking the record-store guy…",
    "arguing about the opener…",
    "sequencing side A…",
    "pulling a few sleeves…",
    "checking the bpm…",
    "holding out for the closer…",
    "cutting one that didn't earn it…",
  ],
  resolving: [
    "matching wax to Spotify…",
    "checking the barcodes…",
    "cueing up the tracks…",
    "aligning the tape heads…",
    "winding the cassette…",
    "labelling the spine…",
  ],
  // a jam set being picked (GeneratingProgress): a circle of players, so
  // never a word about keys or difficulty
  jamming: [
    "tuning up…",
    "picking songs the whole circle knows…",
    "saving the singalong for the middle…",
    "finding a soft one to close…",
  ],
  // the refine flow: same card, one instruction, a few tracks swapped
  rewinding: [
    "rewinding the tape…",
    "reading your note…",
    "listening back to the sequence…",
    "finding the track that's off…",
    "splicing in a replacement…",
    "keeping what worked…",
    "checking the segue…",
    "re-dubbing side A…", // the card has only a side A (2026-11-29)
  ],
};
export type ChatterPool = keyof typeof CHATTER;
const CHATTER_MS = 2600;

// `variant` (2026-11-29): "aside" is the run panel's flavour line — a
// <p class="run-aside">, Georgia italic, faint, under the status counts and
// never inside a list of events, so it cannot be read as one (a design
// panel took "re-dubbing side B…" in the refine log for a real step).
// "inline" is the older log-line form; `inline` the boolean it replaced.
export default function StudioChatter({
  pool: name,
  variant,
  inline,
}: {
  pool: ChatterPool;
  // "margin" (2026-11-30, panel round 4): a margin note on the paper —
  // "♪ arguing about the opener…" at the sleeve's or card's foot, in the
  // card's serif italic, never beside the status (it read as agent activity)
  variant?: "inline" | "aside" | "margin";
  inline?: boolean;
}) {
  const pool = CHATTER[name];
  // the line is kept with the pool it was picked from, so a new stage shows
  // its own first line in the same render that brings the stage (derived,
  // not reset by an effect a frame later)
  const [picked, setPicked] = useState({ pool, line: pool[0] });
  const line = picked.pool === pool ? picked.line : pool[0];
  useEffect(() => {
    // then wander the pool without repeating the line that's on screen
    let current = pool[0];
    const id = setInterval(() => {
      const rest = pool.filter((l) => l !== current);
      current = rest[Math.floor(Math.random() * rest.length)];
      setPicked({ pool, line: current });
    }, CHATTER_MS);
    return () => clearInterval(id);
  }, [pool]);
  // key on the text so the fade-in re-runs on every change
  if (variant === "margin") {
    return (
      <p className="margin-note" aria-hidden key={line}>
        <span className="margin-note-mark">♪</span> {line}
      </p>
    );
  }
  if (variant === "aside") {
    return (
      <p className="run-aside" aria-hidden key={line}>
        {line}
      </p>
    );
  }
  return (
    <div
      className={"studio-chatter" + (inline || variant === "inline" ? " inline" : "")}
      aria-hidden
      key={line}
    >
      {line}
    </div>
  );
}
