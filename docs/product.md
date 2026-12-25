# Product principles

What Mixtape is, and how to decide when a change could go either way. For
people and for Claude. The format follows
[Boris Cherny's post of 2026-12-23](https://x.com/bcherny); the content is ours.
See also [design.md](design.md) and [security.md](security.md).

## What it is

Type a mood. Claude picks eight songs in a deliberate order and writes one line
about each. Every song is checked against Spotify. One tap saves the card as a
real public playlist, and the visitor keeps it from there. No login.

It is for a stranger who followed a link, on a phone, with a minute to spare.
Judge every change from that person's first visit.

## Principles

**1. A stranger gets the whole product without signing in.**
Spotify allows this app five connected accounts, permanently. "Connect your
Spotify" fails for almost everyone, so it is never the main path, and no core
feature may depend on it. Playlists are saved to Mixtape's own account instead.
Why: [ADR 0002](decisions/0002-host-account-public-playlists-over-per-user-saves.md).

**2. Show doubt, don't hide it.**
A song Spotify can't confirm stays on the card, marked unverified, and is left
off the playlist. Never drop it silently, and never present it as confirmed.
Liner notes can still be wrong; we measure how often and never claim zero.

**3. A plain note beats an impressive false one.**
With no fact to state, a note describes the sound. If a rule makes notes duller
but truer, keep the rule.

**4. Progress on screen is real.**
Every step shown comes from an event on the server. No invented stages, no fake
percentages. If a wait feels long, show more of what is really happening.

**5. The card belongs to the visitor.**
Replacing one song changes one song. A refine leaves the songs it didn't touch
exactly as they were. A failed or stopped change leaves the card as it was, and
the message says so.

**6. A prompt is private; a playlist is public.**
The prompt never goes on the playlist, the shelf, the share page or into
analytics. Titles and vibe lines are public, so they describe a mood, never a
person.

**7. A saved playlist is a promise.**
Never delete one or make it private: that removes it from the library of
everyone who saved it. To moderate, hide it from our shelf.

**8. Limits are part of the product.**
Spotify's daily search quota is shared by everyone, so there is a daily ceiling.
Say which limit was reached, what the visitor can still do, and when to come
back. A limit is not an error. A failure on our side gives the visitor's
allowance back where we safely can (`refundsRun` in `server/runCaps.ts`).

**9. Link to the experts instead of copying them.**
Jam mode links out for chords, tabs and lyrics. We don't host them, and a note
never states a key, a chord or a difficulty.
Why: [spec 0006](../specs/0006-jam-session-set.md).

## What it is not

- Not personalized. It doesn't read a visitor's library or listening history.
  A playlist they choose as a starting point is the only exception.
- Not a music player, a social network or a place to manage playlists.
- Not based on tempo or energy data. Spotify doesn't give it to this app.
- Not "your playlist" at the moment of saving. It lives on Mixtape's account
  until the visitor adds it to their library. Say "keep it", not "it's yours".

## When principles pull against each other

1. Truth beats polish.
2. The visitor's privacy beats sharing and analytics.
3. The first visit beats features for connected accounts.
4. Keeping the app up for everyone beats one visitor's extra run.

## Before adding a feature

- Does it work for a guest on a phone?
- What does it cost in model spend and Spotify searches, and which cap covers it?
- What does the visitor see when it fails?
- Can something be removed instead?

How we know it works: [ADR 0003](decisions/0003-tests-vs-evals-split.md) splits
tests from evals, and `server/metrics.ts` counts views, prompts, cards and saves.
