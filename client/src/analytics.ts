// Product analytics: what visitors click and do, via PostHog.
//
// server/metrics.ts counts the funnel, and it stays the source of truth: it
// sees every visitor, ad blocker or not. This adds what the server can't see:
// clicks, where people came from (referrer, UTM), device, and the path one
// visitor took.
//
// Off unless VITE_POSTHOG_KEY is set at build time (Railway service
// variables reach the build), and off in `vite dev` unless
// VITE_POSTHOG_DEV=1, so local work never pollutes the numbers. Off, every
// call here is a no-op and posthog-js is never downloaded.
//
// Privacy, on purpose:
// - cookieless_mode "always": no cookie, no localStorage, no sessionStorage;
//   PostHog derives a daily anonymous id from a server-side hash. That is
//   why there is no consent banner. It ONLY works once "cookieless server
//   hash mode" is switched on in the PostHog project settings — otherwise
//   PostHog drops these events.
// - nothing the visitor typed or picked is sent: a prompt can be more personal
//   than they meant it to be (useSave.ts draws the same line). Anything
//   clickable that shows it has the class ph-no-capture, and labels are never
//   sent (below). e2e/analytics.spec.ts checks both.
// - the owner's own visits are never sent: useSession starts this only once
//   /auth/status has said who is looking, and not at all for the owner. (An
//   owner who made a mixtape before connecting again after a redeploy is a
//   guest until they do: docs/operations.md.)
//
// The "no-external" bundle never loads a script from PostHog's CDN, so
// script-src stays 'self'; connect-src in server/http/security.ts admits the
// ingestion host.

type Props = Record<string, string | number | boolean | null>;

type PostHogLike = { capture: (event: string, props?: Props) => void };

const KEY: string | undefined = import.meta.env.VITE_POSTHOG_KEY;
const HOST: string = import.meta.env.VITE_POSTHOG_HOST || "https://eu.i.posthog.com";
const ENABLED = Boolean(KEY) && (!import.meta.env.DEV || import.meta.env.VITE_POSTHOG_DEV === "1");

let client: PostHogLike | null = null;
let started = false;
let off = !ENABLED;
// events fired before the lazy chunk lands; bounded so a blocked load
// can't grow it forever
const queue: [string, Props | undefined][] = [];
const QUEUE_MAX = 50;

// Called once, after the session check. The owner testing their own app
// shouldn't show up as a visitor, so for them posthog-js is never loaded.
export function startAnalytics({ owner }: { owner: boolean }): void {
  if (off || started || typeof window === "undefined") return;
  started = true;
  if (owner) {
    off = true;
    queue.length = 0;
    return;
  }
  import("posthog-js/dist/module.no-external")
    .then(({ default: posthog }) => {
      posthog.init(KEY!, {
        api_host: HOST,
        defaults: "2025-05-24",
        cookieless_mode: "always",
        person_profiles: "identified_only",
        // some labels quote the visitor: a take's tab has their refine note
        autocapture: { element_attribute_ignorelist: ["aria-label", "title"] },
        capture_pageview: true,
        capture_pageleave: true,
        respect_dnt: true,
        disable_surveys: true,
      });
      client = posthog;
      for (const [event, props] of queue.splice(0)) client.capture(event, props);
    })
    .catch(() => {
      // blocked by an extension or offline — analytics is never worth an error
      off = true;
      queue.length = 0;
    });
}

// One named event. Props are facts about the action (counts, kinds, flags),
// never what the visitor typed.
export function track(event: string, props?: Props): void {
  if (off) return;
  if (client) client.capture(event, props);
  else if (queue.length < QUEUE_MAX) queue.push([event, props]);
}
