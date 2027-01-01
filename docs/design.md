# Design principles

How Mixtape looks, reads and behaves. For people and for Claude. Exact values
live in `client/src/styles/tokens.css` with the reasoning beside them; this file
is the intent behind them. See also [product.md](product.md) and
[security.md](security.md).

## The idea

A record sleeve pinned to a sunlit clay wall. The card is an object someone made
for you; everything around it is the wall. If a new element competes with the
card, it is wrong.

## Principles

**1. No surprises.**
Everything tappable says what it does and where it goes. No hidden links, no
whole-row links without a visible cue, no side effect the screen doesn't
announce.

**2. Say each thing once.**
When a screen feels noisy, look for two elements stating the same fact and
delete one before touching spacing or color.

**3. Phone first.**
Most visitors arrive from a link on a phone. No sideways scrolling at 390px. A
laptop gets more room for detail, not a different product.

**4. The card first, the machinery on request.**
How the mixtape was made is interesting and stays one tap away, closed by
default.

**5. Motion explains or stays out.**
Animate to show that something is working or where it went. Everything must still
make sense with reduced motion on.

**6. Keep what the visitor made.**
Errors, stops and limits never clear the prompt or the card. Undo beats "are you
sure?"; ask only when work would really be lost.

## Color and contrast

- There are two surfaces: the clay wall and paper. Each has its own inks. Don't
  use a paper ink on the wall or a wall ink on paper.
- **Nothing dark sits directly on the wall.** Dark text can't reach readable
  contrast there. The wall's three inks look nearly identical on purpose:
  darkening one to "improve hierarchy" breaks accessibility.
- Show hierarchy through size and weight, not color.
- Body text needs at least 4.5:1 contrast, component edges at least 3:1. Measure
  against the real background, including glows and gradients.
- Never let color alone carry meaning.

## Type

| Face | Job |
|---|---|
| Archivo Black | The wordmark, titles and main buttons |
| Space Grotesk | Sentences and controls people read |
| Space Mono | Data and print details: times, counts, track numbers |
| Georgia italic | The curator's voice on a mixtape card: vibe line and notes |
| Fraunces | Taglines and panel headlines; in italic, the curator's voice on a jam card |

- Use the `--fs-*` sizes; don't add in-between ones. 11px is the floor on the
  card, 14px in the run panel.
- Text fields are 16px, or iOS zooms in when they are tapped.

## Words

- Plain words. Say "save", "songs" and "mixtape", not "press", "resolve" or
  "commit". Visitors don't see builder words.
- A message has one cause and one next step. Say whose fault it is when it is
  ours: "our side, not yours".
- Say what happened to their work: "Your card is unchanged."
- Don't promise what we can't check, and don't guess at a cause.
- Visitor messages about runs, saves and shares belong in
  `client/src/messages.ts`, so there is one voice.

## Accessibility

- Everything works by keyboard, with a visible focus ring.
- Aim for 44px touch targets on a phone, and at least 40px inside a dense row.
- Run milestones are announced to screen readers.
- A link that leaves the site or opens a new tab says so in its accessible name.

## Building it

- Colors and sizes come from tokens. A variant's own colors are declared on that
  variant, as jam mode does with `.card--jam`.
- One stylesheet per surface, imported into a layer in
  `client/src/styles/index.css`. Unlayered CSS beats every layer, so don't add
  any.
- A variant is a modifier on the existing component, not a copy of it. The normal
  mixtape card must not change when a variant does.
- No new fonts, hosts or UI libraries without a strong reason. The page's
  security policy (`CSP` in `server/http/security.ts`) blocks unknown hosts anyway.

## Before calling it done

Look at it, don't infer it: at 390px and at laptop width, with a long title, an
unverified song, a failed run and reduced motion on.
