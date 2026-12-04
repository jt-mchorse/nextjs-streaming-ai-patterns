/**
 * The suite passes whatever the shell exports (#241).
 *
 * Three things are checked:
 *
 * 1. `HERMETIC_ENV_VARS` in the setup file is the set of variables the code
 *    can read. The set is derived from `process.env` reads in the app source
 *    and `scripts/`, the names `scripts/capture_demo.ts` passes to
 *    `envOrDefault`, and the reads in the installed Anthropic SDK, so a new
 *    read fails here until the setup file clears it.
 * 2. None of those variables is set when a test file starts. This runs in the
 *    child process below too, where every one of them was exported.
 * 3. A child `vitest run` over every test file that names one of the
 *    variables, with all of them exported to values that would change the
 *    result, exits 0.
 *
 * The child includes this file, and `HERMETIC_ENV_CHILD` stops it spawning a
 * child of its own.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { describe, expect, it } from "vitest";

import config from "../vitest.config";
import { HERMETIC_ENV_VARS } from "./support/hermetic-env-vars";
import { ROOT, readRepoFiles, readSourceFiles, sourceFiles, stripComments } from "./support/source-files";

const SETUP_FILE = "test/support/hermetic-env.ts";
const SELF = `test/${basename(__filename)}`;
const IN_CHILD = process.env.HERMETIC_ENV_CHILD === "1";

/**
 * Taken at import, before any test in this file can change the environment.
 * Nothing this file imports deletes a variable, so with the setup file
 * unregistered these are the shell's values.
 */
const AT_LOAD: Record<string, string | undefined> = Object.fromEntries(
  HERMETIC_ENV_VARS.map((name) => [name, process.env[name]]),
);

/**
 * Read by the SDK and left alone:
 * - `DEBUG`: `core.js` logs requests when it is exactly `"true"`. It changes
 *   no result (the full suite was run with `DEBUG=true` and passed), and
 *   vitest and vite read the same variable for their own logging, so
 *   clearing it would take that away from someone debugging a test.
 */
const NOT_CLEARED = new Set(["DEBUG"]);

const SDK_FILES = ["index.js", "core.js"] as const;

/** A value for each variable that the code would act on if it saw it. */
const HOSTILE: Record<(typeof HERMETIC_ENV_VARS)[number], string> = {
  ANTHROPIC_API_KEY: "sk-ant-from-the-shell-not-real",
  ANTHROPIC_MODEL: "claude-from-the-shell",
  ANTHROPIC_AUTH_TOKEN: "token-from-the-shell",
  ANTHROPIC_BASE_URL: `http:${"/".repeat(2)}127.0.0.1:9`,
  CAPTURE_BASE_URL: "not-a-url",
  CAPTURE_HEADED: "1",
  CAPTURE_OUT: "/nonexistent/from-the-shell.webm",
  CAPTURE_PACE_MS: "banana",
};

function namesReadByRepo(): Set<string> {
  const files = [
    ...readSourceFiles().map(([, text]) => text),
    ...sourceFiles("scripts").map((rel) => readFileSync(join(ROOT, rel), "utf8")),
  ];
  const patterns = [
    /process\.env\.([A-Z][A-Z0-9_]*)/g,
    /process\.env\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g,
    /envOrDefault\(\s*["']([A-Z][A-Z0-9_]*)["']/g,
  ];
  const names = new Set<string>();
  for (const text of files) {
    const code = stripComments(text);
    for (const re of patterns) for (const m of code.matchAll(re)) names.add(m[1]);
  }
  return names;
}

function namesReadBySdk(): Set<string> {
  const patterns = [
    /readEnv\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
    /env\??\.?\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g,
  ];
  const names = new Set<string>();
  for (const file of SDK_FILES) {
    const code = stripComments(
      readFileSync(join(ROOT, "node_modules", "@anthropic-ai", "sdk", file), "utf8"),
    );
    for (const re of patterns) for (const m of code.matchAll(re)) names.add(m[1]);
  }
  return names;
}

/** Test files, other than this one, whose text names a cleared variable. */
function filesNamingAVariable(): string[] {
  return readRepoFiles()
    .filter(([rel]) => rel.startsWith("test/") && rel.endsWith(".test.ts") && rel !== SELF)
    .filter(([, text]) => HERMETIC_ENV_VARS.some((name) => text.includes(name)))
    .map(([rel]) => rel)
    .sort();
}

function runChild(files: string[]): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [join(ROOT, "node_modules", "vitest", "vitest.mjs"), "run", ...files],
      {
        cwd: ROOT,
        env: { ...process.env, ...HOSTILE, HERMETIC_ENV_CHILD: "1" },
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : -1;
        resolve({ code, output: `${stdout}\n${stderr}` });
      },
    );
  });
}

describe("hermetic environment (#241)", () => {
  it("the scans find the reads they are there to find", () => {
    // A floor under the equality below, so a scan that stops matching cannot
    // make it compare a short list to a short list.
    const repo = namesReadByRepo();
    for (const n of ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "CAPTURE_HEADED", "CAPTURE_OUT"]) {
      expect(repo, n).toContain(n);
    }
    const sdk = namesReadBySdk();
    for (const n of ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", ...NOT_CLEARED]) {
      expect(sdk, n).toContain(n);
    }
  });

  it("the setup file clears exactly the variables the code and the SDK read", () => {
    const read = [...new Set([...namesReadByRepo(), ...namesReadBySdk()])]
      .filter((n) => !NOT_CLEARED.has(n))
      .sort();
    expect([...HERMETIC_ENV_VARS].sort()).toEqual(read);
  });

  it("vitest.config.ts registers the setup file", () => {
    expect(config.test?.setupFiles).toEqual([SETUP_FILE]);
  });

  it("none of the variables is set when a test file starts", () => {
    const set = Object.entries(AT_LOAD).filter(([, v]) => v !== undefined);
    expect(set).toEqual([]);
  });

  it("has a value to export for every cleared variable", () => {
    expect(Object.keys(HOSTILE).sort()).toEqual([...HERMETIC_ENV_VARS].sort());
  });

  it.skipIf(IN_CHILD)(
    "the files that name a variable pass with every variable exported",
    async () => {
      const files = filesNamingAVariable();
      // The file from the issue, and a floor so an empty list cannot pass.
      expect(files).toContain("test/anthropic-stream.test.ts");
      expect(files.length).toBeGreaterThanOrEqual(10);

      const { code, output } = await runChild([...files, SELF]);
      expect(output).toMatch(/Test Files {2}\d+ passed \(\d+\)/);
      expect(output).not.toMatch(/\bfailed\b/);
      expect(code, output.slice(-4000)).toBe(0);
    },
    120_000,
  );
});
