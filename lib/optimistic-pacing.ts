// How long `POST /api/optimistic` waits before answering a valid request (#250).
//
// The route used to answer as soon as it had parsed the body. `decide()` is a
// hash, so on a local or same-region server the reply was back in 2-5 ms and
// the optimistic `(improving…)` state the page exists to show was on screen for
// about one frame: 13-23 ms over six clicks against `next start` in headless
// Chromium. A rollback read as a bare red flash with nothing before it.
//
// A real model call takes time; this stands in for it, the way the mock
// streamers pace their tokens and `streamCheckpoints` paces its events (#230).

import { abortableSleep } from "./stream-delay";

/**
 * Milliseconds between a valid request and its answer.
 *
 * Fixed, with no jitter: this endpoint sends one reply, so there is no rhythm
 * for jitter to make look natural, and a fixed wait keeps the whole exchange
 * reproducible alongside the deterministic decision (D-010).
 *
 * Why 400. The pending row dims through Tailwind's default 150 ms
 * `transition-all`, so a wait shorter than that never reaches the dimmed state
 * at all. 400 ms leaves about 250 ms fully dimmed with `(improving…)` readable,
 * which is roughly one reading fixation, and it stays well under the second or
 * so at which a wait starts to feel like the page stalling. It is also far
 * inside the 5 s the capture script allows each click to settle.
 */
export const OPTIMISTIC_RESPONSE_DELAY_MS = 400;

/**
 * Wait `ms` before the route answers, ending early if `signal` aborts.
 *
 * Resolves in both cases and never rejects, so a client that goes away
 * mid-wait (D-007) releases the handler at once and leaves no timer or abort
 * listener behind; that is `abortableSleep`'s contract (#179). `ms` is a
 * parameter so a test can pass 0 instead of sleeping.
 */
export async function waitBeforeAnswering(
  signal?: AbortSignal,
  ms: number = OPTIMISTIC_RESPONSE_DELAY_MS,
): Promise<void> {
  await abortableSleep(ms, signal);
}
