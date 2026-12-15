/**
 * A run of `error-recovery-client` that its effect cleanup has cancelled sets
 * no state afterwards, even when the effect has already run again (#244).
 *
 * The "this mount is gone" flag was a `useRef` shared by every run of the
 * mount effect. The cleanup set it to `true` and the next run of the effect
 * set it back to `false`, so the cancelled run's `if (aborted.current) return`
 * stopped nothing once a newer run had started. React StrictMode does exactly
 * that in `next dev`: effect, cleanup, effect again, with the same refs and the
 * same state. Measured in a browser on the issue: the first request's abort
 * rejection set the phase to "fatal" about 20 ms after the second request
 * started, and "fatal error" stayed on screen until the simulated drop.
 *
 * This repo has no component-render harness, so React's hooks are mocked the
 * way `error-recovery-resume-claim.test.ts` mocks them, with one difference:
 * `useEffect` does not run the mount effect, it hands it to the test. The test
 * then runs it, runs its cleanup, and runs it again, which is the sequence
 * StrictMode performs. Refs and state are created once and shared by both
 * runs, as they are in React.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

type Call = { slot: number; value: unknown };
const calls: Call[] = [];
const state: unknown[] = [];
let slot = 0;
let mountEffect: (() => () => void) | null = null;

vi.mock("react", () => ({
  useState: (initial: unknown) => {
    const mine = slot++;
    state[mine] = initial;
    return [
      initial,
      (v: unknown) => {
        const next = typeof v === "function" ? (v as (p: unknown) => unknown)(state[mine]) : v;
        state[mine] = next;
        calls.push({ slot: mine, value: next });
      },
    ];
  },
  useRef: (initial: unknown) => ({ current: initial }),
  // The component has two effects. The mount effect is the one with an empty
  // dependency list; the pill-clearing effect (`[lastResume]`) is not driven.
  useEffect: (fn: () => () => void, deps?: unknown[]) => {
    if (deps !== undefined && deps.length === 0) mountEffect = fn;
  },
}));

// Slots in declaration order: 0 text, 1 phase, 2 lastResume, 3 recoveryReason,
// 4 recoveryCount.
const TEXT = 0;
const PHASE = 1;
const REASON = 3;
const COUNT = 4;

const enc = new TextEncoder();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: string, cond: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !cond(); i++) await sleep(5);
  if (!cond()) throw new Error(`timed out waiting for: ${what}`);
}

function sse(chunks: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

const abortError = () => new DOMException("signal is aborted without reason", "AbortError");

/** A request that stays pending until its signal aborts, then rejects, as `fetch` does. */
function pendingUntilAborted(signal: AbortSignal): Promise<Response> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(abortError()));
  });
}

const CLEAN = [
  'data: {"kind":"text","index":1,"text":"Hello"}\n\n',
  'data: {"kind":"text","index":2,"text":" world"}\n\n',
  "event: done\ndata: {}\n\n",
];

/** Two tokens, then the route's simulated-drop `error` frame at token 2. */
const DROPPED = [
  'data: {"kind":"text","index":1,"text":"Hello"}\n\n',
  'data: {"kind":"text","index":2,"text":" world"}\n\n',
  'event: error\ndata: {"reason":"stream dropped after 2 text tokens (simulated)","last_token":2}\n\n',
];

type FetchImpl = (n: number, signal: AbortSignal) => Promise<Response>;

/** Render the component once with `fetch` stubbed; returns the mount effect and what was requested. */
async function render(impl: FetchImpl) {
  calls.length = 0;
  state.length = 0;
  slot = 0;
  mountEffect = null;
  vi.stubGlobal("React", { createElement: () => null });
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: { signal?: AbortSignal }) => {
      urls.push(url);
      return impl(urls.length, init!.signal!);
    }),
  );
  const { ErrorRecoveryClient } = await import("../components/error-recovery-client");
  ErrorRecoveryClient();
  if (mountEffect === null) throw new Error("the component registered no mount effect");
  return { effect: mountEffect as () => () => void, urls };
}

const of = (s: number, from = 0) =>
  calls
    .slice(from)
    .filter((c) => c.slot === s)
    .map((c) => c.value);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a cancelled run of error-recovery-client sets no state (#244)", () => {
  it("StrictMode's effect, cleanup, effect: the aborted first request never shows fatal error", async () => {
    const { effect, urls } = await render((n, signal) =>
      n === 1 ? pendingUntilAborted(signal) : Promise.resolve(sse(CLEAN)),
    );
    const cleanup = effect();
    cleanup();
    effect();
    await until("the second run to finish", () => state[PHASE] === "done");
    // Give the first run's rejection every chance to land after `done` too.
    await sleep(20);

    expect(urls).toEqual(["/api/error-recovery?checkpoint=0", "/api/error-recovery?checkpoint=0"]);
    expect(of(PHASE)).not.toContain("fatal");
    expect(of(REASON)).toEqual([]);
    expect(state[PHASE]).toBe("done");
    expect(state[TEXT]).toBe("Hello world");
  });

  it("a first response that arrives after the cleanup is not reported as fatal", async () => {
    // The request resolved (here with a 503) but the cleanup and the next run
    // of the effect happened before `run` got to look at it.
    let answerFirst: (r: Response) => void = () => {};
    const { effect, urls } = await render((n) =>
      n === 1
        ? new Promise<Response>((resolve) => {
            answerFirst = resolve;
          })
        : Promise.resolve(sse(CLEAN)),
    );
    const cleanup = effect();
    cleanup();
    effect();
    answerFirst(new Response("down", { status: 503 }));
    await until("the second run to finish", () => state[PHASE] === "done");
    await sleep(20);

    expect(urls).toHaveLength(2);
    expect(of(PHASE)).not.toContain("fatal");
    expect(of(REASON)).toEqual([]);
  });

  it("a run cancelled mid-stream renders no later token and starts no reconnect", async () => {
    // The effect re-runs while the first run is streaming and the state is
    // kept (StrictMode does this before any token; Fast Refresh can do it
    // later). One more chunk is already on its way, then the aborted read
    // rejects.
    let first!: ReadableStreamDefaultController<Uint8Array>;
    const { effect, urls } = await render((n) =>
      n === 1
        ? Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  first = controller;
                  controller.enqueue(enc.encode('data: {"kind":"text","index":1,"text":"Hello"}\n\n'));
                },
              }),
              { status: 200 },
            ),
          )
        : pendingUntilAborted(new AbortController().signal), // the second run just stays connecting
    );
    const cleanup = effect();
    await until("the first run to render a token", () => state[TEXT] === "Hello");
    cleanup();
    const afterCleanup = calls.length;
    effect();
    first.enqueue(enc.encode('data: {"kind":"text","index":2,"text":" STALE"}\n\n'));
    await sleep(20);
    try {
      first.error(abortError());
    } catch {
      // Already cancelled by the run noticing it is stale: nothing left to fail.
    }
    // Past the 250 ms back-off a reconnect from the stale run would wait for.
    await sleep(320);

    expect(state[TEXT]).toBe("Hello");
    expect(of(REASON, afterCleanup)).toEqual([]);
    // The second run's own "streaming" is the only phase written after the cleanup.
    expect(of(PHASE, afterCleanup)).toEqual(["streaming"]);
    expect(urls).toEqual(["/api/error-recovery?checkpoint=0", "/api/error-recovery?checkpoint=0"]);
  });

  it("a cancelled run whose body then simply ends reports no drop", async () => {
    let first!: ReadableStreamDefaultController<Uint8Array>;
    const { effect, urls } = await render((n) =>
      n === 1
        ? Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  first = controller;
                  controller.enqueue(enc.encode('data: {"kind":"text","index":1,"text":"Hello"}\n\n'));
                },
              }),
              { status: 200 },
            ),
          )
        : pendingUntilAborted(new AbortController().signal),
    );
    const cleanup = effect();
    await until("the first run to render a token", () => state[TEXT] === "Hello");
    cleanup();
    const afterCleanup = calls.length;
    effect();
    first.close();
    await sleep(320);

    expect(of(REASON, afterCleanup)).toEqual([]);
    expect(of(PHASE, afterCleanup)).toEqual(["streaming"]);
    expect(urls).toHaveLength(2);
  });

  it("a run cancelled during its reconnect back-off does not reconnect", async () => {
    // The first run saw the simulated drop and is waiting 250 ms to resume
    // when the effect is cleaned up and run again.
    const { effect, urls } = await render((n) =>
      n === 1 ? Promise.resolve(sse(DROPPED)) : pendingUntilAborted(new AbortController().signal),
    );
    const cleanup = effect();
    await until("the first run to see the drop", () => state[PHASE] === "recovering");
    cleanup();
    effect();
    await sleep(320);

    expect(urls).toEqual(["/api/error-recovery?checkpoint=0", "/api/error-recovery?checkpoint=0"]);
    expect(of(COUNT)).toEqual([]);
  });

  it("an unmount with no second run still lands nothing from the aborted request (control)", async () => {
    // Green before the fix as well: with no later run nothing set the shared
    // flag back to false. It is here so the fix cannot trade this case away.
    const { effect, urls } = await render((_n, signal) => pendingUntilAborted(signal));
    const cleanup = effect();
    const afterStart = calls.length;
    cleanup();
    await sleep(20);

    expect(urls).toHaveLength(1);
    expect(calls.slice(afterStart)).toEqual([]);
  });

  it("a single uninterrupted run still streams, recovers from the drop and finishes (control)", async () => {
    const { effect, urls } = await render((n) =>
      Promise.resolve(
        sse(n === 1 ? DROPPED : ['data: {"kind":"text","index":3,"text":"!"}\n\n', "event: done\ndata: {}\n\n"]),
      ),
    );
    effect();
    await until("the run to finish", () => state[PHASE] === "done");

    expect(urls).toEqual(["/api/error-recovery?checkpoint=0", "/api/error-recovery?checkpoint=2"]);
    expect(state[TEXT]).toBe("Hello world!");
    expect(of(COUNT)).toEqual([1]);
    expect(of(PHASE)).not.toContain("fatal");
  });
});
