import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import SharedMixtape from "./components/SharedMixtape.tsx";
import { sharedIdFrom } from "./share.ts";
import "./styles/index.css";
// after index.css, so its @layer order is declared first
import RunsPage from "./runs/RunsPage.tsx";

// One screen, plus the share page (/m/<playlist id>) a shared link lands on.
// No router: that is the only other path, and the server sends index.html
// for it with the mixtape's own link-preview tags (server/shares.ts).
const sharedId = sharedIdFrom(window.location.pathname);

// /runs: the owner's fleet view of every curator run (runs/RunsPage.tsx).
const isRuns = window.location.pathname.replace(/\/+$/, "") === "/runs";

createRoot(document.getElementById("root")!).render(
  isRuns ? <RunsPage /> : sharedId ? <SharedMixtape id={sharedId} /> : <App />,
);
