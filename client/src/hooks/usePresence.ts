import { useEffect, useState } from "react";

// Keeps a panel mounted for `exitMs` after `open` goes false, so it can
// animate out. Opening needs no help: CSS @starting-style gives the panel a
// closed pose to transition from on its first frame. Without this the seed
// picker vanished in one frame and everything under it jumped up. Reduced
// motion skips the wait.
const REDUCED_MOTION =
  typeof window !== "undefined" &&
  !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function usePresence(open: boolean, exitMs: number) {
  const [mounted, setMounted] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const t = setTimeout(() => setMounted(false), REDUCED_MOTION ? 0 : exitMs);
    return () => clearTimeout(t);
  }, [open, exitMs]);

  return open || mounted;
}
