/**
 * The `/partial-json` day list keeps its slots while the plan streams in (#248).
 *
 * The list drew three placeholder cards only while `daily_plan` was empty:
 * `plan.length > 0 ? plan : [{}, {}, {}]`. The moment the first day parsed it
 * drew that one card alone, so the list went 3 cards -> 1 -> 2 -> 3 during a
 * run, under page copy that says placeholders "fill the not-yet-parsed slots
 * so the UI never jumps".
 *
 * The first block replays the committed mock stream (the chunks the route
 * serves) through the real parser and renders the real component at every
 * chunk, so it checks what is drawn rather than a copy of the rule. Hooks are
 * mocked the same way as in `terminal-phase-affordances.test.ts`: `useState`
 * hands back seeded state in declaration order and the element is rendered
 * with React's server renderer.
 */
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let seeded: unknown[] = [];
let slot = 0;

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const mine = slot++;
      return [mine < seeded.length ? seeded[mine] : initial, () => {}];
    },
    useCallback: (fn: unknown) => fn,
    useRef: (initial: unknown) => ({ current: initial }),
    useEffect: () => {},
  };
});

import { PartialJsonClient } from "../components/partial-json-client";
import { mockJsonStream } from "../lib/mock-json-stream";
import { parsePartialJson } from "../lib/partial-json";

beforeAll(() => {
  // The test transform compiles JSX to a bare `React.createElement`.
  vi.stubGlobal("React", { createElement, Fragment });
});
afterAll(() => {
  vi.unstubAllGlobals();
});

// PartialJsonClient state slots: phase, parsed, isComplete, bufferLen, error.
function render(phase: string, parsed: unknown, isComplete: boolean, bufferLen = 55): string {
  seeded = [phase, parsed, isComplete, bufferLen, null];
  slot = 0;
  return renderToStaticMarkup(PartialJsonClient());
}

/** The day cards, one string of inner HTML per `<li>`. */
function cards(html: string): string[] {
  return html.split("<li ").slice(1).map((s) => s.slice(0, s.indexOf("</li>")));
}

const PULSE = "animate-pulse";
const NOT_RECEIVED = ">not received<";
const count = (s: string, needle: string) => s.split(needle).length - 1;

const day = (n: number) => ({ day: n, morning: `m${n}`, afternoon: `a${n}`, evening: `e${n}` });
const plan = (...days: object[]) => ({ destination: "Austin, TX", daily_plan: days });

interface Step {
  planLength: number | null;
  isComplete: boolean;
  cards: string[];
}

/** Render the client once per chunk of the committed mock stream. */
async function replay(): Promise<Step[]> {
  const steps: Step[] = [];
  let buffer = "";
  for await (const event of mockJsonStream({ baseDelayMs: 0, jitterMs: 0 })) {
    if (event.type !== "json_delta") continue;
    buffer += event.delta;
    const r = parsePartialJson<{ daily_plan?: unknown[] }>(buffer);
    steps.push({
      planLength: Array.isArray(r.value?.daily_plan) ? r.value.daily_plan.length : null,
      isComplete: r.isComplete,
      cards: cards(render("streaming", r.value, r.isComplete, buffer.length)),
    });
  }
  return steps;
}

describe("the day list while the committed mock stream is replayed (#248)", () => {
  it("never draws fewer cards than the three it started with", async () => {
    const steps = await replay();
    const idle = cards(render("idle", null, false, 0)).length;
    expect(idle).toBe(3);
    const drawn = steps.map((s) => s.cards.length);
    expect(Math.min(...drawn)).toBe(3);
    // The count never goes down from one chunk to the next.
    for (let i = 1; i < drawn.length; i++) {
      expect(drawn[i], `chunk ${i + 1}`).toBeGreaterThanOrEqual(drawn[i - 1] ?? 0);
    }
  });

  it("fills the slots in place: parsed days first, placeholders after", async () => {
    const steps = await replay();
    const partial = steps.filter(
      (s) => !s.isComplete && s.planLength !== null && s.planLength > 0 && s.planLength < 3,
    );
    // Anti-vacuity: the stream does pass through one-day and two-day parses.
    expect(new Set(partial.map((s) => s.planLength))).toEqual(new Set([1, 2]));
    for (const step of partial) {
      const parsedDays = step.planLength ?? 0;
      expect(step.cards).toHaveLength(3);
      step.cards.forEach((card, idx) => {
        expect(card).toContain(`Day ${idx + 1}<`);
        // A slot the parser has not reached is three pulsing fields.
        if (idx >= parsedDays) expect(count(card, PULSE)).toBe(3);
      });
      // The first card of a two-day parse is a finished day.
      if (parsedDays === 2) expect(count(step.cards[0] ?? "", PULSE)).toBe(0);
    }
  });

  // Control: green before and after the fix.
  it("ends on the three received days with nothing left pulsing", async () => {
    const last = (await replay()).at(-1);
    expect(last?.isComplete).toBe(true);
    expect(last?.cards).toHaveLength(3);
    expect(count(last?.cards.join("") ?? "", PULSE)).toBe(0);
  });
});

describe("the day list for a seeded parse (#248)", () => {
  it.each([1, 2])("streaming with %i parsed day(s) still draws three cards", (n) => {
    const days = [day(1), day(2)].slice(0, n);
    const drawn = cards(render("streaming", plan(...days), false));
    expect(drawn).toHaveLength(3);
    expect(drawn[0]).toContain("m1");
    expect(count(drawn.slice(n).join(""), PULSE)).toBe((3 - n) * 3);
    expect(drawn[2]).toContain("Day 3<");
  });

  it("an interrupted run keeps the slots it never filled, marked not received", () => {
    const drawn = cards(render("interrupted", plan(day(1)), false));
    expect(drawn).toHaveLength(3);
    expect(drawn[0]).toContain("m1");
    expect(count(drawn[0] ?? "", NOT_RECEIVED)).toBe(0);
    expect(count(drawn.slice(1).join(""), NOT_RECEIVED)).toBe(6);
    expect(drawn.join("")).not.toContain(PULSE);
  });

  // Controls: green before and after the fix.
  it("a plan longer than three days grows past three cards", () => {
    const drawn = cards(render("streaming", plan(day(1), day(2), day(3), day(4)), false));
    expect(drawn).toHaveLength(4);
    expect(drawn[3]).toContain("m4");
  });

  it("a complete parse draws exactly the days it holds, with no placeholder", () => {
    const drawn = cards(render("done", plan(day(1)), true));
    expect(drawn).toHaveLength(1);
    expect(drawn.join("")).not.toContain(PULSE);
    expect(drawn.join("")).not.toContain(NOT_RECEIVED);
  });

  it("before any day has parsed the list is three placeholder cards", () => {
    expect(cards(render("idle", null, false, 0))).toHaveLength(3);
    const drawn = cards(render("streaming", { destination: "Austin, TX" }, false));
    expect(drawn).toHaveLength(3);
    expect(count(drawn.join(""), PULSE)).toBe(9);
  });
});
