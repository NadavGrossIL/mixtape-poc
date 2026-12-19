// What every grader takes and gives back. A grader reads one saved entry of a
// run's cards.json and never writes anything; grade.ts does the files.

// One problem, and where it is. `track` counts from 1, as a person would.
export type Finding = { kind: string; track?: number; detail: string; text: string };

// pass / fail   code is sure
// clear/flagged code only points; a person decides what a flag means
export type Grade = { status: "pass" | "fail" | "clear" | "flagged"; findings: Finding[] };

export type SavedTrack = { ref?: string; artist: string; title: string; note?: string; spotifyUri?: string; shownReleaseDate?: string | null };
export type SavedEntry = {
  id: string;
  mode?: string;
  prompt?: string;
  error?: string;
  card?: { title?: string; vibe?: string; tracks: SavedTrack[] };
};
// An entry that has its card: the only kind a grader is handed.
export type CardEntry = SavedEntry & { card: NonNullable<SavedEntry["card"]> };

// null: this eval does not ask its question of this card. Never a pass.
export type Grader = { name: string; grade: (entry: CardEntry) => Grade | null };
