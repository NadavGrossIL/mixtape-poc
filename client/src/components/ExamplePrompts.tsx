// The example-prompt chips, right under the composer and ahead of the sample.
// A chip hands its prompt to `onPick`; the composer stays editable.

// Each example shows a different thing to ask for: a language and a discovery,
// an era and an occasion, a skill. None is the sample card's prompt
// (SampleCard.tsx): the same sentence twice on one screen reads as noise.
const EXAMPLES = [
  "hebrew indie that deserves a bigger audience",
  "90s hip-hop for a newborn's first road trip",
  "fastest rap verses ever recorded — Rap God energy",
];

export default function ExamplePrompts({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="examples">
      <h2 className="section-note">or start from one of these</h2>
      <div className="chips">
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            className="chip"
            onClick={() => onPick(ex)}
          >
            {ex}
          </button>
        ))}
      </div>
    </div>
  );
}
