import { useCallback, useSyncExternalStore } from "react";

// Whether a CSS media query matches now, kept current as it changes. The
// browser owns this value, so React reads it through useSyncExternalStore
// rather than copying it into state from an effect: the first render already
// has the right answer, and no render ever shows a stale one. `subscribe` is
// kept stable per query, or React would resubscribe on every render.
export default function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const mq = window.matchMedia?.(query);
      mq?.addEventListener("change", onChange);
      return () => mq?.removeEventListener("change", onChange);
    },
    [query]
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(query).matches ?? false);
}
