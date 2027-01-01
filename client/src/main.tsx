import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import ErrorBoundary from "./components/ErrorBoundary.tsx";
import SharedMixtape from "./components/SharedMixtape.tsx";
import { sharedIdFrom } from "./share.ts";
import "./styles/index.css";

// The owner's view of every curator run, loaded only on its own page: a
// visitor never needs it.
const RunsPage = lazy(() => import("./runs/RunsPage.tsx"));

// One screen, plus the share page (/m/<playlist id>) a shared link lands on
// and the owner's /runs. No router: those are the only other paths, and for a
// share link the server sends index.html with the mixtape's own link-preview
// tags (server/shares.ts).
const sharedId = sharedIdFrom(window.location.pathname);
const isRuns = window.location.pathname.replace(/\/+$/, "") === "/runs";

// StrictMode runs effects twice in development, so there /auth/status and
// /api/latest are asked for twice on load.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <Suspense fallback={null}>
        {isRuns ? <RunsPage /> : sharedId ? <SharedMixtape id={sharedId} /> : <App />}
      </Suspense>
    </ErrorBoundary>
  </StrictMode>,
);
