// The browser tests (client/e2e/): `npm run test:e2e`, from client/. Not part
// of `npm run gate` — they need a downloaded Chromium
// (`npx playwright install chromium --only-shell`).
import { defineConfig } from "@playwright/test";

// A port of its own, never reused: 5173 may be serving another checkout.
// 127.0.0.1, not localhost, for the reason in vite.config.ts.
const PORT = Number(process.env.E2E_PORT) || 5199;
const URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "e2e",
  outputDir: "node_modules/.cache/playwright",
  forbidOnly: true,
  use: { baseURL: URL, browserName: "chromium" },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort`,
    url: URL,
    reuseExistingServer: false,
    // Analytics is on, so a test can read what it sends. The host does not
    // exist: no test can reach the real project, even one that forgets serve().
    env: { VITE_POSTHOG_KEY: "phc_test", VITE_POSTHOG_DEV: "1", VITE_POSTHOG_HOST: "https://posthog.test" },
  },
});
