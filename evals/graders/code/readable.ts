// readable: is any of the text on the card broken?
//
// Some cards came back with letters written as codes (\u05d0), cut off or
// lost. A visitor sees that, and Spotify can't find a song whose name is
// broken, so `tracks` often fails the same card.

import type { CardEntry, Finding, Grade, Grader } from "../types.ts";

// A backslash, the sign for an unknown character, or a control character other
// than a tab or a line break.
const BROKEN = /\\|\uFFFD|(?![\t\n\r])\p{Cc}/u;

function grade({ card }: CardEntry): Grade {
  const check = (kind: string, text = "", track?: number): Finding[] =>
    BROKEN.test(text) ? [{ kind, ...(track ? { track } : {}), detail: "broken characters", text }] : [];
  const findings = [
    ...check("title", card.title),
    ...check("vibe", card.vibe),
    ...card.tracks.flatMap((t, i) => [
      ...check("artist", t.artist, i + 1),
      ...check("song", t.title, i + 1),
      ...check("note", t.note, i + 1),
    ]),
  ];
  return { status: findings.length ? "fail" : "pass", findings };
}

const readable: Grader = { name: "readable", grade };

export { readable };
