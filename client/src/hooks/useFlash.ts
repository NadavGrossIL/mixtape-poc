import { useEffect, useRef, useState } from "react";

// A label that flips for a beat after a click ("link copied ✓"), then
// flips back. One timer per flash: a second click restarts the beat instead
// of letting the first click's timer cut it short, and the timer goes with
// the component, so no state is set after it unmounts.
export default function useFlash(ms = 1800): [boolean, () => void] {
  const [on, setOn] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flash = () => {
    window.clearTimeout(timer.current);
    setOn(true);
    timer.current = window.setTimeout(() => setOn(false), ms);
  };
  return [on, flash];
}
