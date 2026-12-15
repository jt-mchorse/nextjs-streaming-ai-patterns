/**
 * Every improved name a demo id ships can be committed from the page (#243).
 *
 * `decide` succeeds when the seed's low bit is 0, and it used to hand that
 * same seed to the name draw. Every seed that reached the draw was therefore
 * even. Since #154 the draw excludes the name already showing, which leaves
 * two candidates out of three, and an even number modulo two is always 0: the
 * first remaining candidate won every time. Replaying the page's flow (send
 * the committed name as `current_name`, chain each success into the next
 * click) for 100000 clicks per id on main committed two names per id and never
 * the third. The custom-id fallback had the same fault in its `% 1000` suffix.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { DEMO_NAMES, decide, decisionSplitOver } from "../lib/optimistic-decision";

const SOURCE = readFileSync(resolve(__dirname, "..", "lib", "optimistic-decision.ts"), "utf8");

/** The shipped name lists, read from the source so a new name is covered. */
function shippedNames(): Map<string, string[]> {
  const start = SOURCE.indexOf("const IMPROVEMENTS");
  const end = SOURCE.indexOf("};", start);
  const block = SOURCE.slice(start, end);
  const out = new Map<string, string[]>();
  for (const entry of block.matchAll(/"([^"]+)":\s*\[([^\]]*)\]/g)) {
    out.set(
      entry[1],
      [...entry[2].matchAll(/"([^"]+)"/g)].map((m) => m[1]),
    );
  }
  return out;
}

/** The page's flow: the committed name goes back in as `current_name`. */
function chain(id: string, clicks: number) {
  let current = id;
  const steps: { ok: boolean; name?: string; current: string }[] = [];
  for (let k = 1; k <= clicks; k++) {
    const d = decide({ id, click_count: k, current_name: current });
    steps.push({ ok: d.ok, name: d.ok ? d.improved_name : undefined, current });
    if (d.ok) current = d.improved_name;
  }
  return steps;
}

describe("the shipped name lists as this test reads them", () => {
  it("finds three names for each of the five demo ids", () => {
    const names = shippedNames();
    expect([...names.keys()]).toEqual([...DEMO_NAMES]);
    for (const list of names.values()) {
      expect(list).toHaveLength(3);
      expect(new Set(list).size).toBe(3);
    }
  });
});

describe("every shipped name is reachable through the page's flow (#243)", () => {
  it.each([...DEMO_NAMES])("%s commits each of its names within 200 chained clicks", (id) => {
    const committed = new Set(
      chain(id, 200)
        .filter((s) => s.ok)
        .map((s) => s.name),
    );
    expect([...committed].sort()).toEqual([...(shippedNames().get(id) ?? [])].sort());
  });

  it.each([...DEMO_NAMES])(
    "%s: with its first name showing, later clicks draw both of the other two",
    (id) => {
      const [first, ...others] = shippedNames().get(id) ?? [];
      const drawn = new Set<string>();
      for (let k = 2; k <= 200; k++) {
        const d = decide({ id, click_count: k, current_name: first });
        if (d.ok) drawn.add(d.improved_name);
      }
      expect([...drawn].sort()).toEqual([...others].sort());
    },
  );

  it("a custom id's disambiguating suffix takes odd values as well as even ones", () => {
    const suffixes: number[] = [];
    for (let k = 2; k <= 2000; k++) {
      const d = decide({ id: "report.txt", click_count: k, current_name: "report-improved.md" });
      if (!d.ok) continue;
      const m = /^report-improved-(\d+)\.md$/.exec(d.improved_name);
      expect(m).not.toBeNull();
      suffixes.push(Number(m?.[1]));
    }
    expect(suffixes.length).toBeGreaterThan(900);
    expect(suffixes.some((n) => n % 2 === 1)).toBe(true);
    expect(suffixes.some((n) => n % 2 === 0)).toBe(true);
  });
});

describe("what the fix must not change", () => {
  it("no chained success commits the name already showing (#154)", () => {
    for (const id of DEMO_NAMES) {
      for (const step of chain(id, 200)) {
        if (step.ok) expect(step.name).not.toBe(step.current);
      }
    }
  });

  it("the first click commits the first name of each list", () => {
    for (const [id, list] of shippedNames()) {
      expect(decide({ id, click_count: 1 })).toEqual({ ok: true, improved_name: list[0] });
    }
  });

  it("the split figures in the file's header still hold", () => {
    const over = (from: number, to: number) => decisionSplitOver(DEMO_NAMES, { from, to });
    expect(over(2, 11)).toEqual({ successes: 25, failures: 25 });
    expect(over(2, 1001)).toEqual({ successes: 2500, failures: 2500 });
    expect(over(1, 10)).toEqual({ successes: 27, failures: 23 });
    expect(over(1, 2)).toEqual({ successes: 8, failures: 2 });
    expect(over(1, 1)).toEqual({ successes: 5, failures: 0 });
  });

  it("whether a click succeeds does not depend on current_name", () => {
    for (const id of DEMO_NAMES) {
      const bare = [];
      for (let k = 1; k <= 200; k++) bare.push(decide({ id, click_count: k }).ok);
      expect(chain(id, 200).map((s) => s.ok)).toEqual(bare);
    }
  });

  it("a refusal still reaches all three reasons", () => {
    const reasons = new Set<string>();
    for (const id of DEMO_NAMES) {
      for (let k = 2; k <= 200; k++) {
        const d = decide({ id, click_count: k });
        if (!d.ok) reasons.add(d.reason);
      }
    }
    expect(reasons.size).toBe(3);
  });
});
