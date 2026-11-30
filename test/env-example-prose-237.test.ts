/**
 * `.env.example`'s comments describe what the key and the model do (#237).
 *
 * The Quickstart tells the reader to `cp .env.example .env.local`, so these
 * comments are the first thing they read about `ANTHROPIC_API_KEY`. Since PR #6
 * they said the mode is shown "in the footer" and that the key and
 * `ANTHROPIC_MODEL` apply to "every demo" / "the demos". The footer is the
 * licence line, the mode pill is in each page's header, and only
 * `/streaming-text` has a live path (#169, #171). `test/env-example.test.ts`
 * (#136) locks the variable names, not the prose.
 *
 * The live pages are derived from the routes with the same rule as
 * `test/page-mode-matches-route.test.ts`. The controls pin the facts the prose
 * has to match, so the lock cannot go green by moving the pill instead.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DEFAULT_MODEL } from "@/lib/anthropic-stream";

import { ROOT, sourceFiles } from "./support/source-files";

const read = (p: string): string => readFileSync(join(ROOT, p), "utf-8");

/**
 * The comment block above each `NAME=value` line, as one line of prose, plus
 * the value. A blank line ends a block.
 */
function parseEnvExample(text: string): Map<string, { prose: string; value: string }> {
  const out = new Map<string, { prose: string; value: string }>();
  let pending: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const assign = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (assign) {
      out.set(assign[1], { prose: pending.join(" ").replace(/\s+/g, " ").trim(), value: assign[2] });
      pending = [];
    } else if (line.startsWith("#")) {
      pending.push(line.replace(/^#+\s?/, ""));
    } else {
      pending = [];
    }
  }
  return out;
}

const IMPORTS_LIVE_STREAMER = /import\s*\{[^}]*\bstreamText\b[^}]*\}\s*from\s*"@\/lib\/anthropic-stream"/;

function routesFetchedBy(pageSrc: string): string[] {
  const out = new Set<string>();
  for (const m of pageSrc.matchAll(/from\s*"@\/components\/([\w-]+)"/g)) {
    const file = `components/${m[1]}.tsx`;
    if (!existsSync(join(ROOT, file))) continue;
    for (const f of read(file).matchAll(/fetch\(\s*[`"']\/api\/([\w-]+)/g)) out.add(f[1]);
  }
  return [...out];
}

const PAGES = sourceFiles("app")
  .map((rel) => /^app\/([\w-]+)\/page\.tsx$/.exec(rel)?.[1])
  .filter((name): name is string => name !== undefined);

const LIVE = PAGES.filter((page) =>
  routesFetchedBy(read(`app/${page}/page.tsx`)).some((route) =>
    IMPORTS_LIVE_STREAMER.test(read(`app/api/${route}/route.ts`)),
  ),
);
const MOCK_ONLY = PAGES.filter((page) => !LIVE.includes(page));

const ENV = parseEnvExample(read(".env.example"));
const KEY = ENV.get("ANTHROPIC_API_KEY") ?? { prose: "", value: "" };
const MODEL = ENV.get("ANTHROPIC_MODEL") ?? { prose: "", value: "" };

/** `/name` as a whole path, so `/streaming-text` does not match `/streaming-text-2`. */
const names = (page: string) => new RegExp(`(^|[\\s(\`])/${page}(?![\\w-])`);

describe("the parser reads a comment block per variable", () => {
  it("joins wrapped lines, and a blank line ends a block", () => {
    const parsed = parseEnvExample(["# stray", "", "# one", "# two", "A=1", "B="].join("\n"));
    expect(parsed.get("A")).toEqual({ prose: "one two", value: "1" });
    expect(parsed.get("B")).toEqual({ prose: "", value: "" });
  });

  it("finds a comment for both variables (anti-vacuity)", () => {
    expect(KEY.prose.length).toBeGreaterThan(40);
    expect(MODEL.prose.length).toBeGreaterThan(40);
  });
});

describe(".env.example prose matches the app (#237)", () => {
  it("does not put the mode in the footer", () => {
    expect(KEY.prose).not.toMatch(/footer/i);
    expect(MODEL.prose).not.toMatch(/footer/i);
  });

  it("says the mode is shown in the page header", () => {
    expect(KEY.prose).toMatch(/\bheader\b/i);
  });

  it("the key's comment names every page with a live path as the only ones it switches", () => {
    for (const page of LIVE) expect(KEY.prose, `/${page}`).toMatch(names(page));
    expect(KEY.prose).toMatch(/\bonly\b/i);
    expect(KEY.prose).toMatch(/\blive\b/i);
  });

  it("the model's comment is scoped to the live pages, not to 'the demos'", () => {
    for (const page of LIVE) expect(MODEL.prose, `/${page}`).toMatch(names(page));
    expect(MODEL.prose).not.toMatch(/\b(the|every|all|each) demos?\b/i);
  });

  it("neither comment names a mock-only page as live", () => {
    // A mock-only page may be named, but not in a sentence about switching.
    for (const page of MOCK_ONLY) {
      for (const prose of [KEY.prose, MODEL.prose]) {
        const sentence = prose.split(/(?<=\.)\s+/).find((s) => names(page).test(s)) ?? "";
        expect(sentence, `/${page}`).not.toMatch(/switch(es)? to live|used by/i);
      }
    }
  });

  it("the count of pages that stay on mock is the derived one", () => {
    const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"];
    const m = /\bother (\w+) pages?\b/i.exec(KEY.prose);
    if (m === null) return; // No count stated, nothing to drift.
    expect(m[1].toLowerCase()).toBe(WORDS[MOCK_ONLY.length] ?? String(MOCK_ONLY.length));
  });
});

describe("control: the facts the prose has to match", () => {
  it("one page has a live path and four do not", () => {
    expect(LIVE).toEqual(["streaming-text"]);
    expect(MOCK_ONLY).toHaveLength(4);
  });

  it("the layout footer shows no mode", () => {
    const layout = read("app/layout.tsx");
    const footer = layout.slice(layout.indexOf("<footer"), layout.indexOf("</footer>"));
    expect(footer.length).toBeGreaterThan(20);
    expect(footer).not.toMatch(/data-stream-mode|getStreamMode|\bmode\b|mock|live/i);
    expect(layout).not.toMatch(/getStreamMode/);
  });

  it.each(PAGES)("/%s renders its mode inside the page <header>", (page) => {
    const src = read(`app/${page}/page.tsx`);
    const open = src.indexOf("<header");
    const pill = src.indexOf("data-stream-mode");
    const close = src.indexOf("</header>");
    expect(open).toBeGreaterThan(-1);
    expect(pill).toBeGreaterThan(open);
    expect(pill).toBeLessThan(close);
    expect(src.indexOf("data-stream-mode", close)).toBe(-1);
  });

  it("the documented default and the example value are DEFAULT_MODEL", () => {
    expect(MODEL.value).toBe(DEFAULT_MODEL);
    expect(/Default: (\S+?)\.?$/.exec(MODEL.prose)?.[1]).toBe(DEFAULT_MODEL);
  });
});
