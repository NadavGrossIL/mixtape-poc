import { Component, type ReactNode } from "react";
import SiteHeader from "./SiteHeader";

// The last resort: without it, a render that throws leaves a blank page. React
// logs what was thrown. RELOAD brings the card back because currentCard.ts
// keeps it for the tab.
export default class ErrorBoundary extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <div className="app">
        <SiteHeader compact />
        <main className="main-col">
          <div className="shared-missing" role="alert">
            <p>Something broke on this page — our side, not yours. A mixtape you had on screen is still in this tab.</p>
            <button type="button" className="btn-press" onClick={() => window.location.reload()}>
              RELOAD
            </button>
          </div>
        </main>
      </div>
    );
  }
}
