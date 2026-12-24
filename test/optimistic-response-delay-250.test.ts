/**
 * `POST /api/optimistic` waits before answering a valid request (#250).
 *
 * The route answered as soon as it had parsed the body, so the optimistic
 * `(improving…)` state the `/optimistic-rollback` page exists to show was on
 * screen for about one frame (13-23 ms measured in headless Chromium against
 * `next start`). It now waits `OPTIMISTIC_RESPONSE_DELAY_MS` first.
 *
 * `setTimeout` is faked here, so no test in this file sleeps. Only
 * `setTimeout`/`clearTimeout` are faked: reading a `Request` body must keep
 * running on the real event loop.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "../app/api/optimistic/route";
import { decide } from "../lib/optimistic-decision";
import { OPTIMISTIC_RESPONSE_DELAY_MS, waitBeforeAnswering } from "../lib/optimistic-pacing";
import { ROOT, sourceFiles } from "./support/source-files";

function request(body: string, signal?: AbortSignal): NextRequest {
  return new Request("http://localhost/api/optimistic", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    ...(signal ? { signal } : {}),
  }) as unknown as NextRequest;
}

/** One turn of the real event loop (`setImmediate` is not faked). */
const turn = (): Promise<void> => new Promise((r) => setImmediate(r));

/**
 * Let the handler run until it is either settled or parked on a timer, without
 * advancing the fake clock.
 */
async function settleOrPark(isSettled: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !isSettled() && vi.getTimerCount() === 0; i++) await turn();
}

interface Call {
  readonly promise: Promise<Response>;
  readonly settled: () => boolean;
}

function call(req: NextRequest): Call {
  let done = false;
  const promise = POST(req).finally(() => {
    done = true;
  });
  return { promise, settled: () => done };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the delay constant (#250)", () => {
  it("is a whole number of milliseconds, a few hundred", () => {
    expect(Number.isInteger(OPTIMISTIC_RESPONSE_DELAY_MS)).toBe(true);
    // Above the 150 ms opacity transition on the pending row, which a shorter
    // wait would not let finish; below a second, where it reads as a stall.
    expect(OPTIMISTIC_RESPONSE_DELAY_MS).toBeGreaterThan(150);
    expect(OPTIMISTIC_RESPONSE_DELAY_MS).toBeLessThan(1000);
  });
});

describe("a valid request is answered after the delay (#250)", () => {
  const VALID: ReadonlyArray<[string, { id: string; click_count: number; current_name?: string }]> = [
    ["a first click, which commits", { id: "untitled-2.txt", click_count: 1 }],
    ["a second click, which rolls back", { id: "untitled-2.txt", click_count: 2, current_name: "spec-2026-q2.md" }],
    ["a custom id", { id: "report.txt", click_count: 3 }],
  ];

  it.each(VALID)("%s is still pending 1 ms before the delay and answered at it", async (_label, body) => {
    const c = call(request(JSON.stringify(body)));
    await settleOrPark(c.settled);
    expect(c.settled(), "answered with no wait").toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(OPTIMISTIC_RESPONSE_DELAY_MS - 1);
    await turn();
    expect(c.settled(), "answered before the delay had passed").toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const res = await c.promise;
    expect(res.status).toBe(200);
    // The wait changes when the answer is sent, never what it is (D-010).
    expect(await res.json()).toEqual(decide(body));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the second click of untitled-2.txt really is a rollback (the case above is not two commits)", () => {
    expect(decide({ id: "untitled-2.txt", click_count: 1 }).ok).toBe(true);
    expect(decide({ id: "untitled-2.txt", click_count: 2, current_name: "spec-2026-q2.md" }).ok).toBe(false);
  });
});

describe("a 400 is not delayed (#250)", () => {
  const BAD: ReadonlyArray<[string, string]> = [
    ["a body that is not JSON", "{not-json"],
    ["a JSON null", "null"],
    ["a JSON array", "[]"],
    ["a missing id", '{"click_count":1}'],
    ["an empty id", '{"id":"","click_count":1}'],
    ["a fractional click_count", '{"id":"untitled-1.txt","click_count":1.5}'],
    ["a zero click_count", '{"id":"untitled-1.txt","click_count":0}'],
    ["a non-string current_name", '{"id":"untitled-1.txt","click_count":1,"current_name":7}'],
  ];

  it.each(BAD)("%s is refused without a timer being set", async (_label, raw) => {
    const c = call(request(raw));
    await settleOrPark(c.settled);
    // The fake clock has not moved, so a delayed 400 would still be pending.
    expect(c.settled()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    const res = await c.promise;
    expect(res.status).toBe(400);
    expect((await res.json()).ok).toBe(false);
  });
});

describe("the wait ends when the request is aborted (#250, D-007)", () => {
  it("an abort mid-wait releases the handler with the clock unmoved, and nothing rejects", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const ac = new AbortController();
      const body = { id: "untitled-2.txt", click_count: 2 };
      const c = call(request(JSON.stringify(body), ac.signal));
      await settleOrPark(c.settled);
      expect(c.settled()).toBe(false);
      expect(vi.getTimerCount()).toBe(1);

      ac.abort();
      for (let i = 0; i < 20 && !c.settled(); i++) await turn();
      expect(c.settled(), "the handler kept waiting after the abort").toBe(true);
      // The pending timer was cleared, not left to fire later.
      expect(vi.getTimerCount()).toBe(0);

      // It resolves; it does not throw. Nobody reads the reply, and it is the
      // same decision it would have been.
      const res = await c.promise;
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(decide(body));

      await turn();
      await turn();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("control: without an abort the same request is still waiting after those turns", async () => {
    const c = call(request(JSON.stringify({ id: "untitled-2.txt", click_count: 2 })));
    await settleOrPark(c.settled);
    for (let i = 0; i < 20; i++) await turn();
    expect(c.settled()).toBe(false);
    await vi.advanceTimersByTimeAsync(OPTIMISTIC_RESPONSE_DELAY_MS);
    expect((await c.promise).status).toBe(200);
  });
});

describe("waitBeforeAnswering (#250)", () => {
  it("defaults to the exported constant", async () => {
    let done = false;
    const p = waitBeforeAnswering().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(OPTIMISTIC_RESPONSE_DELAY_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
  });

  it("sets no timer when given 0, which is how the other route tests skip the wait", async () => {
    await waitBeforeAnswering(undefined, 0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("no other test file pays the delay for real (#250)", () => {
  // Every test file that imports the route either zeroes the wait or fakes the
  // clock. Derived from the shared test-file walk, so a new route test that
  // does neither fails here instead of quietly adding 400 ms per request to
  // the suite.
  const importers = sourceFiles("test")
    .filter((rel) => rel.endsWith(".test.ts"))
    .filter((rel) => /from "[^"]*app\/api\/optimistic\/route"/.test(readFileSync(resolve(ROOT, rel), "utf8")));

  it("finds the route's test files, this one included", () => {
    expect(importers).toContain("test/optimistic-response-delay-250.test.ts");
    expect(importers).toContain("test/optimistic-route.test.ts");
    expect(importers.length).toBeGreaterThanOrEqual(5);
  });

  it.each(importers)("%s mocks the pacing module or fakes timers", (rel) => {
    const src = readFileSync(resolve(ROOT, rel), "utf8");
    expect(/vi\.mock\("@\/lib\/optimistic-pacing"/.test(src) || /vi\.useFakeTimers\(/.test(src)).toBe(true);
  });
});
