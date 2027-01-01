// How a generate or refine run failed, kept out of the hooks so it is
// unit-tested under Node (server/test/runFailure.test.ts): the refused HTTP
// response, the stream's `error` events, and which kind of failure a caught
// error is. What each one SAYS lives in messages.ts (2026-11-29: one copy
// table keyed by the server's `code`, so every message has one voice).

import { CapError, PlainError, QUOTA_COPY, StreamDroppedError, isQuotaEvent } from "./sse.ts";
import { isNetworkFailure } from "./failures.ts";
import type { RefusalCode, RunFailureCode } from "./types.ts";

export type FailureCode = RunFailureCode | RefusalCode;

// 2026-11-29: the server's machine code rides on the thrown error, so the
// catch can word the failure from the code instead of from prose. sse.ts's
// error classes are not this package's, so the code is an own property set
// here rather than a constructor argument.
// `refunded` (2026-11-30, inspector plan item 12) rides the same way: the
// stream's error frame said this run was given back to the visitor's daily
// allowance (a failure on our side, server/runCaps.ts refundsRun).
type Coded = { failureCode?: FailureCode; refunded?: boolean };
function withCode<E extends Error>(e: E, code: FailureCode | undefined, refunded = false): E {
  if (code) (e as E & Coded).failureCode = code;
  if (refunded) (e as E & Coded).refunded = true;
  return e;
}
function refundedOf(e: unknown): boolean {
  return e instanceof Error && (e as Error & Coded).refunded === true;
}
export function codeOf(e: unknown): FailureCode | undefined {
  return e instanceof Error ? (e as Error & Coded).failureCode : undefined;
}

// A response that wasn't ok, as the error the run throws. `body` is its JSON,
// or {} when it had none; `fallback` is the route's own fault text.
export function responseFailure(
  status: number,
  body: { error?: string; code?: FailureCode },
  fallback: string
): Error {
  if (status === 429) return withCode(new CapError(body.error), body.code);
  if (status === 400 && body.error) return withCode(new PlainError(body.error), body.code ?? "invalid");
  return withCode(new Error(body.error || fallback), body.code);
}

// The stream's `error` events, gathered while the stream is read and judged
// once it ends. The quota flag sticks once any event carried it; the rest
// are the last event's.
export interface StreamErrors {
  quota: boolean;
  outage: string | null;
  detail: string | null;
  error: string | null;
  code: RunFailureCode | null;
  refunded: boolean;
}

export function noStreamErrors(): StreamErrors {
  return { quota: false, outage: null, detail: null, error: null, code: null, refunded: false };
}

export function noteStreamError(
  acc: StreamErrors,
  data: { message?: string; detail?: string; quota?: boolean; outage?: boolean; code?: RunFailureCode; refunded?: boolean } | null,
  fallback: string
): void {
  if (isQuotaEvent(data)) acc.quota = true;
  if (data?.outage && data.message) acc.outage = data.message;
  acc.detail = data?.detail ?? null;
  acc.error = data?.detail || data?.message || fallback;
  if (data?.code) acc.code = data.code;
  // sticks once any frame said so: the run was given back exactly once
  if (data?.refunded === true) acc.refunded = true;
}

// the error to throw once the stream has ended, or null when it sent none
export function streamFailure(acc: StreamErrors): Error | null {
  if (acc.quota) return withCode(new CapError(QUOTA_COPY, acc.detail), "quota", acc.refunded);
  if (acc.outage) return withCode(new PlainError(acc.outage, acc.detail), acc.code ?? undefined, acc.refunded);
  if (acc.error) {
    // the plain Error's message is the detail-or-message line it always was;
    // `detail` rides beside it so the owner line comes only from `detail`
    const e = withCode(new Error(acc.error), acc.code ?? undefined, acc.refunded);
    (e as Error & { detail?: string | null }).detail = acc.detail;
    return e;
  }
  return null;
}

// MAKE THE MIXTAPE and REFINE turn into STOP under the visitor's finger. A tap
// this soon is the second half of a double tap, not a stop: taken as one, it
// ends a run that still counts toward the day's few.
const DOUBLE_TAP_MS = 600;

export function isDoubleTap(startedAt: number | null, now: number): boolean {
  return startedAt !== null && now - startedAt < DOUBLE_TAP_MS;
}

// Which kind of failure a run's catch is holding, checked in this order: a
// stop beats everything, and a cap is a cap even with the wifi gone. The cap
// and plain kinds carry the narrowed error, so the catch can read its
// message and detail without a cast. Every kind but a stop carries the
// server's `code` when one came, and `detail` (owner-only, from the stream or
// body's own `detail` field — never the error's message, 2026-11-29: a fault's
// message is the server's generic line, and showing it under the visitor's
// message is how a refine failure grew a second, contradicting sentence).
type Extra = { code?: FailureCode; detail?: string | null; refunded?: boolean };
export type RunFailure =
  | { kind: "aborted"; code?: undefined; detail?: undefined }
  | ({ kind: "cap"; error: CapError } & Extra)
  | ({ kind: "offline" } & Extra)
  | ({ kind: "dropped" } & Extra)
  | ({ kind: "plain"; error: PlainError } & Extra)
  | ({ kind: "fault" } & Extra);

function detailOf(e: unknown): string | null {
  if (e instanceof CapError || e instanceof PlainError) return e.detail;
  const d = e instanceof Error ? (e as Error & { detail?: unknown }).detail : null;
  return typeof d === "string" && d ? d : null;
}

export function classifyRunFailure(e: unknown, online: boolean | undefined): RunFailure {
  if (e instanceof Error && e.name === "AbortError") return { kind: "aborted" };
  const code = codeOf(e);
  const detail = detailOf(e);
  // only when the server said so; absent otherwise, so older shapes compare equal
  const extra = refundedOf(e) ? { code, detail, refunded: true } : { code, detail };
  if (e instanceof CapError) return { kind: "cap", error: e, ...extra };
  if (isNetworkFailure(e, online)) return { kind: "offline", ...extra };
  if (e instanceof StreamDroppedError) return { kind: "dropped" };
  if (e instanceof PlainError) return { kind: "plain", error: e, ...extra };
  return { kind: "fault", ...extra };
}
