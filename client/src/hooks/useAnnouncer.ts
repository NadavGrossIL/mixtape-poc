import { useCallback, useState } from "react";

// What the page's one live region says (a visually hidden role="status"), and
// the way to say the next line. A live region speaks only when its text
// changes, so a line said twice in a row ("Link copied.") gets a no-break space
// at its end the second time.
export default function useAnnouncer(): [string, (line: string) => void] {
  const [said, setSaid] = useState("");
  const say = useCallback((line: string) => setSaid((last) => (line && line === last ? `${line}\u00A0` : line)), []);
  return [said, say];
}
