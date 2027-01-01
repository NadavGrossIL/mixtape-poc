// Every message the visitor reads about a run, a save or a share, in one
// table (2026-11-29, design spec §E). Each one has one cause (the title) and
// one action (the body or a button). Worded here from the server's machine
// `code` (server/failureCode.ts, the refusals' JSON `code`), so the voice is
// one voice; the server's own line is used only when no code came (an older
// server) and for the 400 `invalid` refusals, whose line IS the specific
// cause ("That prompt is too long — keep it under N characters.").
//
// `limited`: the visitor has daily allowances (not the owner). A guest is
// told when something counts toward today's; the owner has no cap, so the
// line would be noise.
//
// `phase` (runNotice's ctx): the caller passes `null` when the run ended
// before any work event (`search`, `searched`, `track`) — the home notice —
// and the wait phase it reached when it halted with work kept on screen.
// waitPhase() says "searching" from `curating` on, before any search, so
// passing it for a zero-work stop would word it as a halted one.
//
// Pure: no React, no DOM. Every row is tested in server/test/messages.test.ts.

import type { RunFailure } from "./runFailure.ts";
import type { WaitPhase } from "./generationRun.ts";
import { SAVE_QUOTA_PREFIX } from "./failures.ts";

// What a notice says (components/Notice.tsx renders it and re-exports these).
// Declared here, not in the component, so this table stays importable under
// Node without React.
// "info" (2026-11-29, panel round 3 L2): a plain status that is neither an
// outcome nor a failure (the share link to copy by hand). The tone picks
// the notice's mark only; the box, type and spacing are the same for all.
export type NoticeTone = "error" | "limit" | "stopped" | "done" | "info";
export interface NoticeContent {
  tone: NoticeTone;
  title: string;
  body?: string;
  detail?: string | null;
}

export type RunKindName = "generate" | "refine" | "replace";

// the server's line, as a sentence
export function sentence(line: string): string {
  const t = line.trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}

const CAP_TITLE = {
  "cap-mixtape": "That's today's new mixtapes used up.",
  "cap-account": "That's today's mixtapes and changes for your account.",
  "cap-network": "That's all for today from this network.",
  "cap-everyone": "Today's mixtapes are all taken.",
} as const;
const CAP_BODY_GENERATE = {
  "cap-mixtape": "Come back tomorrow for more.",
  "cap-account": "Come back tomorrow.",
  "cap-network": "Come back tomorrow.",
  "cap-everyone": "Come back tomorrow — everyone shares one daily Spotify allowance.",
} as const;

// a cause and the generate action for it — a code the server sends on the
// generate stream or a refusal
type Msg = { title: string; body: string; tone?: NoticeContent["tone"] };
type ByCode = Record<
  "locked" | "cross-site" | "curator-offline" | "curator-busy" | "quota" | "seed-unreadable" | "spotify-auth" | "deadline" | "no-card" | "failed",
  Msg
>;
const lookup = (table: ByCode, code: string | undefined): Msg | undefined =>
  code && code in table ? table[code as keyof ByCode] : undefined;

const GENERATE_BY_CODE: ByCode = {
  locked: { title: "This Mixtape is private right now.", body: "Reload the page to enter the passcode again." },
  "cross-site": { title: "That request didn't come from this page.", body: "Reload Mixtape and try again." },
  // no "curator" (builder words, 2026-11-29 design brief): the visitor made
  // a mixtape; the codes keep their names
  "curator-offline": { title: "Mixtape is offline — our side, not yours.", body: "Try again later; your prompt is still here." },
  // the truth (2026-11-30, inspector plan item 10): the AI service was
  // rate-limiting us, in outage.ts's "our side, not yours" voice. It said
  // "Too many people are making mixtapes", a cause the visitor can't check
  // and the Runs page never told.
  "curator-busy": { title: "The AI service we use is rate-limiting us — our side, not yours.", body: "Try again in a minute." },
  quota: { title: "Spotify's daily limit for this app is used up.", body: "Come back tomorrow.", tone: "limit" },
  "seed-unreadable": { title: "We couldn't read that playlist.", body: "Make sure it's public, or make the mixtape without it." },
  "spotify-auth": { title: "Mixtape's Spotify account isn't connected — our side.", body: "Try again later." },
  // "Timed out" first (2026-11-29, panel round 3 S3): the sleeve's spine and
  // the timeline's readout say it that way, and one cause reads one way
  deadline: { title: "Timed out — the run took too long, so it was stopped.", body: "Try again — shorter, simpler prompts finish faster." },
  "no-card": { title: "It couldn't finish a card it was happy with.", body: "Try again — it starts a new run." },
  failed: { title: "Something broke on our side.", body: "Try again — it starts a new run." },
};

// a failed run's cause in the Notice's own words, for the step list's halt
// row (panel round 4: "an error" under a headline blaming load read as two
// stories); the generic title when the cause is unknown
export function failureTitle(code: string | null | undefined, refine = false): string {
  const t = lookup(refine ? REFINE_BY_CODE : GENERATE_BY_CODE, code ?? undefined) ?? GENERATE_BY_CODE.failed;
  return t.title.replace(/\.$/, "");
}

// the refine/replace versions: every body says once that the card is unchanged
const REFINE_BY_CODE: ByCode = {
  locked: GENERATE_BY_CODE.locked,
  "cross-site": GENERATE_BY_CODE["cross-site"],
  "curator-offline": { title: "Mixtape is offline — our side, not yours.", body: "Your card is unchanged — try again later." },
  "curator-busy": { title: GENERATE_BY_CODE["curator-busy"].title, body: "Your card is unchanged — try again in a minute." },
  quota: { title: "Spotify's daily limit for this app is used up.", body: "Your card is unchanged — you can still save it.", tone: "limit" },
  "spotify-auth": { title: "Mixtape's Spotify account isn't connected — our side.", body: "Your card is unchanged — try again later." },
  deadline: { title: "Timed out — the run took too long, so it was stopped.", body: "Your card is unchanged — try a shorter note." },
  "seed-unreadable": { title: "That change didn't go through.", body: "Your card is unchanged — try the same note again." },
  "no-card": { title: "That change didn't go through.", body: "Your card is unchanged — try the same note again." },
  failed: { title: "That change didn't go through.", body: "Your card is unchanged — try the same note again." },
};

function isCap(code: string | undefined): code is keyof typeof CAP_TITLE {
  return !!code && code in CAP_TITLE;
}

// did the run do work worth keeping on screen (the halted screen)? The wait
// side decides halted from work events; a phase past "starting"/"seeding"
// is the same fact as far as copy goes.
function worked(ctx: { written: number; phase: WaitPhase | null }): boolean {
  return ctx.written > 0 || ctx.phase === "searching" || ctx.phase === "writing" || ctx.phase === "checking";
}

function generateStopped(ctx: { limited: boolean; written: number; phase: WaitPhase | null }): NoticeContent {
  if (!worked(ctx)) {
    // The request had reached the server, which counts at the start; a stop
    // before the fetch resolved can't be told apart, so this is the honest
    // worst case.
    return {
      tone: "stopped",
      title: "Stopped before it started.",
      body: ctx.limited ? "It still counts toward today's mixtapes." : undefined,
    };
  }
  const w = ctx.written;
  const title =
    ctx.phase === "checking"
      ? `Stopped while checking — ${w} song${w === 1 ? "" : "s"} written, nothing saved.`
      : w === 0
        ? "Stopped while searching — no songs written yet."
        : `Stopped at ${w} of 8 — nothing was saved.`;
  return {
    tone: "stopped",
    title,
    body: ctx.limited ? "Try again starts from scratch and uses another of today's mixtapes." : "Try again starts from scratch.",
  };
}

export function runNotice(
  run: RunKindName,
  f: RunFailure,
  ctx: { limited: boolean; written: number; phase: WaitPhase | null }
): NoticeContent {
  if (run === "generate") return generateNotice(f, ctx);
  return refineNotice(run, f, ctx.limited);
}

function generateNotice(f: RunFailure, ctx: { limited: boolean; written: number; phase: WaitPhase | null }): NoticeContent {
  if (f.kind === "aborted") return generateStopped(ctx);
  const detail = f.detail ?? null;
  const code = f.code;
  // a failure after work: the partial songs stay on screen, and a guest is
  // told the retry is another of today's (the run was counted at its start)
  // — unless the server gave this one back (`refunded`, a failure on our
  // side, 2026-11-30 inspector plan item 12): then that is what is said,
  // instead, whether or not work was kept
  const again = !ctx.limited ? "" : f.refunded ? ` ${REFUNDED.generate}` : worked(ctx) ? " It uses another of today's mixtapes." : "";
  const out = (title: string, body: string | undefined, tone: NoticeContent["tone"] = "error"): NoticeContent => ({
    tone,
    title,
    body: body !== undefined ? body + (tone === "error" ? again : "") : undefined,
    detail,
  });

  if (f.kind === "cap" || isCap(code)) {
    if (isCap(code)) return out(CAP_TITLE[code], CAP_BODY_GENERATE[code], "limit");
    if (code === "quota") return out(GENERATE_BY_CODE.quota.title, GENERATE_BY_CODE.quota.body, "limit");
    // no code (older server): the server's own line, which already says
    // when to come back; a code meant for another route says it here
    if (f.kind === "cap") return out(sentence(f.error.message), code ? "Come back tomorrow." : undefined, "limit");
  }
  if (f.kind === "offline") return out("You look offline.", "Check your connection, then try again.");
  if (f.kind === "dropped") return out("The connection dropped mid-run.", "Try again — it starts a new run.");
  if (code === "invalid" && f.kind === "plain") return out(sentence(f.error.message), "Edit it and try again.");
  const m = lookup(GENERATE_BY_CODE, code);
  if (m) return out(m.title, m.body, m.tone ?? "error");
  // a plain error with no code: an older server's outage line or a 400
  if (f.kind === "plain") return out(sentence(f.error.message), "Try again in a minute.");
  return out(GENERATE_BY_CODE.failed.title, GENERATE_BY_CODE.failed.body);
}

// a run that failed on our side and was given back (the error frame's
// `refunded: true`, server/runCaps.ts refundsRun): said once, after the
// action, for a visitor with daily allowances only
const REFUNDED = {
  generate: "This one didn't count toward today's mixtapes.",
  refine: "This one didn't count toward today's refines.",
  replace: "This one didn't count toward today's replaces.",
} as const;

function refineNotice(run: "refine" | "replace", f: RunFailure, limited: boolean): NoticeContent {
  if (f.kind === "aborted") {
    return {
      tone: "stopped",
      title: "Stopped — the card is unchanged.",
      body: limited ? `It still counts toward today's ${run === "replace" ? "replaces" : "refines"}.` : undefined,
    };
  }
  const detail = f.detail ?? null;
  const code = f.code;
  const back = limited && f.refunded ? ` ${REFUNDED[run]}` : "";
  const out = (title: string, body: string, tone: NoticeContent["tone"] = "error"): NoticeContent => ({
    tone,
    title,
    body: body + (tone === "error" ? back : ""),
    detail,
  });
  const serverLine = f.kind === "cap" || f.kind === "plain" ? f.error.message : "";

  if (code === "cap-refine") {
    // runCaps.ts's guest line says whether the other allowance is left; the
    // client reads only that phrase, never a number
    return out(
      "That's today's refines used up.",
      /replace a song/i.test(serverLine) ? "You can still replace a song, or save this mixtape." : "This mixtape is still yours to save.",
      "limit"
    );
  }
  if (code === "cap-replace") {
    return out(
      "That's today's replaces used up.",
      /refine it/i.test(serverLine) ? "You can still refine it, or save this mixtape." : "This mixtape is still yours to save.",
      "limit"
    );
  }
  if (isCap(code)) return out(CAP_TITLE[code], "This mixtape is still yours to save.", "limit");
  if (code === "quota") return out(REFINE_BY_CODE.quota.title, REFINE_BY_CODE.quota.body, "limit");
  if (f.kind === "cap") return out(sentence(f.error.message), "This mixtape is still yours to save.", "limit");
  if (f.kind === "offline") return out("You look offline.", "Your card is unchanged — check your connection and refine again.");
  if (f.kind === "dropped") return out("The connection dropped.", "Your card is unchanged — refine again to retry.");
  if (code === "invalid" && f.kind === "plain") return out(sentence(f.error.message), "Shorten it and refine again.");
  const m = lookup(REFINE_BY_CODE, code);
  if (m) return out(m.title, m.body, m.tone ?? "error");
  if (f.kind === "plain") return out(sentence(f.error.message), "Your card is unchanged — try again in a minute.");
  return out(REFINE_BY_CODE.failed.title, REFINE_BY_CODE.failed.body);
}

// ── saving ──

// What a failed save left behind, as the save hook knows it.
//   no-verified  the client refused: nothing on the card was found on Spotify
//   cap          a 429 (cap-save): the daily playlist allowance
//   failed       the stream's `error` event, or a 500 body: the server's
//                code and what this attempt left on Spotify (`playlist`)
//   dropped      the connection died with no `error` event. The server
//                finishes a save nobody is listening to, so a playlist may
//                exist
export type SaveFailure =
  | { kind: "no-verified" }
  | { kind: "cap" }
  | {
      kind: "failed";
      code?: "quota" | "spotify-auth" | "save-failed";
      playlist?: "none" | "discarded" | "exists";
      playlistUrl?: string | null;
      message?: string | null;
    }
  | { kind: "dropped" };

// the one control under a save message: try the save again, or open the
// playlist that does exist
export interface SaveNoticeContent extends NoticeContent {
  action: "retry" | "open" | null;
  playlistUrl?: string;
  aside?: string;
}

// `connected`: the visitor's own Spotify is connected, so a saved playlist also
// goes into their library.
export function saveNotice(f: SaveFailure, ctx: { connected: boolean }): SaveNoticeContent {
  switch (f.kind) {
    case "no-verified":
      return {
        tone: "error",
        title: "None of these songs were found on Spotify, so there's nothing to save.",
        body: "Replace a song, or make another one.",
        action: null,
      };
    case "cap":
      return {
        tone: "limit",
        title: "No more playlists can be saved today.",
        body: "Come back tomorrow — your card stays in this tab.",
        action: null,
      };
    case "dropped":
      return {
        tone: "error",
        title: "The connection dropped while saving — we can't tell if a playlist was made.",
        action: "retry",
        aside: ctx.connected
          ? "Check your Spotify library first: the playlist may already be there."
          : "At worst there will be a second copy on Mixtape's account.",
      };
    case "failed": {
      const quota = f.code === "quota" || (!f.code && !!f.message?.startsWith(SAVE_QUOTA_PREFIX));
      if (quota) {
        return {
          tone: "limit",
          title: "Spotify's daily limit for this app is used up.",
          body: "Come back tomorrow — your card stays in this tab.",
          action: null,
        };
      }
      if (f.code === "spotify-auth") {
        return {
          tone: "error",
          title: "Mixtape's Spotify account isn't connected — our side.",
          body: "Try again later; your card stays here.",
          action: null,
        };
      }
      if (f.playlist === "exists" && f.playlistUrl) {
        return {
          tone: "error",
          title: "The playlist was made, but the last step failed.",
          action: "open",
          playlistUrl: f.playlistUrl,
        };
      }
      if (f.playlist === "discarded") {
        return {
          tone: "error",
          title: "Couldn't add the songs — nothing reached your Spotify library.",
          action: "retry",
        };
      }
      if (f.playlist === "none") {
        return { tone: "error", title: "Couldn't save — no playlist was made.", action: "retry" };
      }
      return { tone: "error", title: "Couldn't save to Spotify.", action: "retry" };
    }
  }
}

// ── the jam set's share link ──

export function shareNotice(kind: "no-songs" | "failed"): NoticeContent {
  return kind === "no-songs"
    ? { tone: "error", title: "None of these songs were found on Spotify, so there's nothing to share." }
    : { tone: "error", title: "Couldn't make the share link.", body: "Try the share button again." };
}

// the link itself, when neither the share sheet nor the clipboard took it:
// a note, not a failure — the link exists (tone "info", L2)
export const SHARE_LINK_BY_HAND: NoticeContent = { tone: "info", title: "Here's the link — copy it by hand." };

// ── saved (tone "done") ──

// Under OPEN IN SPOTIFY once the playlist exists: what happened, and for a
// guest the one step that keeps it. Was a plain "✓ Saved…" line, a fourth
// message style (2026-11-29, panel round 3 L2).
export function savedNotice(toLibrary: boolean): NoticeContent {
  return toLibrary
    ? { tone: "done", title: "Saved to your Spotify library." }
    : { tone: "done", title: "Saved to Spotify as a public playlist.", body: "Open it and tap + in Spotify to keep it." };
}

// ── outcomes (tone "done") ──

// "02, 04 and 06"
export function songNumbers(positions: number[]): string {
  const nums = [...positions].sort((a, b) => a - b).map((p) => String(p + 1).padStart(2, "0"));
  if (nums.length <= 1) return nums.join("");
  return nums.slice(0, -1).join(", ") + " and " + nums[nums.length - 1];
}

// The outcome lines carry no "✓ " of their own any more: the Notice draws
// the tone's mark (2026-11-29, panel round 3 L2). ", marked NEW on the
// card" went too (L6): the NEW stamps say it on the rows themselves.
export function takeNotice(
  state:
    | { kind: "changed"; take: number; positions: number[] }
    | { kind: "words"; take: number }
    | { kind: "replaced"; take: number; positions: number[] }
    | { kind: "undone"; backTo: number }
    | { kind: "redone"; take: number; positions: number[]; words: boolean }
): NoticeContent {
  switch (state.kind) {
    case "changed":
      return { tone: "done", title: `Take ${state.take} — changed ${songNumbers(state.positions)}.` };
    case "words":
      return { tone: "done", title: `Take ${state.take} — rewrote the words; the songs are the same.` };
    case "replaced":
      return { tone: "done", title: `Take ${state.take} — replaced ${songNumbers(state.positions)}.` };
    case "undone":
      return { tone: "done", title: `Back to take ${state.backTo}.` };
    case "redone":
      return {
        tone: "done",
        title: state.words
          ? `Take ${state.take} is back — the words are rewritten again.`
          : `Take ${state.take} is back — changed ${songNumbers(state.positions)}.`,
      };
  }
}

// The note on "↶ Back to take 1"'s line, said once (2026-11-29, panel round 3
// R5): it ended "it still counts toward today's." — today's what? It names
// the allowance, and sits beside the control it is about, so it needs no
// "Undo doesn't give the refine back" to say which.
//   guest      their own refines; the number when the client knows it. It
//              doesn't yet: /auth/status sends no limits, and the server's
//              default (2) is env-overridable, so it is never guessed here
//   account    a connected visitor has one daily total for mixtapes and
//              changes together (runCaps.ts perAccount), not refines
//   owner      no allowance: nothing to say (`limited` false)
export function undoAside(ctx: { limited: boolean; connected: boolean; refineLimit?: number | null }): string | undefined {
  if (!ctx.limited) return undefined;
  // said as what going back costs (nothing), 2026-11-29: "Still one of
  // today's refines" was meant as "undo is free" and nobody read it so.
  // Panel round 6: a tail on the link's own line ("↶ Back to take 1 ·
  // doesn't use a refine"), so the link's words aren't said again
  if (ctx.connected) return "doesn't count toward today's total";
  return "doesn't use a refine";
}

// ── unverified songs ──

// "not on Spotify", the card's tag's words (2026-11-29: "unverified" was
// builder vocabulary). The count only (2026-11-30, inspector plan item 8):
// what that means for the playlist is said once, on the song's own row
// (UNSURE_*), where the choice is.
export function foundLegend(found: number, total: number): string {
  if (found >= total) return `All ${total} on Spotify`;
  return `${found} of ${total} on Spotify`;
}

// The "it wasn't sure" block on an unconfirmed song's row (2026-11-30,
// inspector plan item 8): what was checked, in one line, then the choice
// right there. "couldn't confirm", never "not found": spotify.ts leaves a
// song unresolved both when no result matched well enough and when the
// run's search allowance ran out, and the client can't tell those apart.
// The keep half names what the Save button already does ("SAVE 7 OF 8"),
// with no number: the row doesn't know the count.
export const UNSURE_CHECKED = "We looked for this artist and title on Spotify and couldn't confirm it.";
export const UNSURE_KEEP = "or leave it — Save will skip this song.";
export const UNSURE_KEPT = "It stays off the playlist.";

export const UNVERIFIED_HELP =
  "Spotify didn't confirm this song — it may have been misremembered, or Spotify doesn't carry it. It stays off the playlist.";

export const START_OVER_CONFIRM = "Start a new mixtape? This one isn't on Spotify, so it will be gone.";
