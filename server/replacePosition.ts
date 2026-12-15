// Which row a one-song replace is for: the `position` the browser sends beside
// the card, counted from 0. Pure, so the route stays thin (ADR 0003).
//
// null: no position was sent. A tab opened before 2026-12-15 says kind
// "replace" and names the row only in its sentence, so it keeps the old path
// (lc/curator-lc.ts adjustCard). Anything sent that is not a row of this card
// is refused, never guessed at: a wrong guess replaces a song they wanted.

function replacePosition(sent: unknown, trackCount: number): number | null | { error: string } {
  if (sent === undefined) return null;
  if (typeof sent === "number" && Number.isInteger(sent) && sent >= 0 && sent < trackCount) return sent;
  return { error: "That song isn't on the mixtape." };
}

export { replacePosition };
