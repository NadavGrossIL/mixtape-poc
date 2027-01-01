import { useEffect, useRef, useState } from "react";

// What a button says for a beat after a press ("link copied ✓", "couldn't
// copy"), then null again. One timer per flash: a second press starts the beat
// again, and the timer goes with the component.
export default function useFlash(ms = 1800): [string | null, (words: string) => void] {
  const [said, setSaid] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const say = (words: string) => {
    window.clearTimeout(timer.current);
    setSaid(words);
    timer.current = window.setTimeout(() => setSaid(null), ms);
  };
  return [said, say];
}
