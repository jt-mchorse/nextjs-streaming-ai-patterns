/**
 * `npm test` passes whatever the developer's shell exports (#241).
 *
 * With `ANTHROPIC_MODEL=claude-other` exported, one test in
 * `test/anthropic-stream.test.ts` failed: its block saved and restored the
 * variable but never cleared it before expecting the default model. The
 * README calls the suite hermetic. `test/support/hermetic-env.ts` now removes
 * every variable the code reads before each test file loads.
 *
 * Three things are checked here:
 * - the list the setup file works from equals the set of variables the source reads,
 *   derived from the repo's code and from the SDK constructor, so a new read
 *   fails here until it is listed;
 * - none of those variables is visible to a test;
 * - a child vitest run over every test file that touches `process.env`, with
 *   all of the variables exported, exits 0. The child run includes this file,
 *   which is how the second check gets exercised with the variables really
 *   exported. `HERMETIC_ENV_CHILD` marks the child so it does not spawn again.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { HERMETIC_ENV_VARS } from "./support/hermetic-env-vars";
import { ROOT, readSourceFiles, sourceFiles, stripComments } from "./support/source-files";

const CHILD_MARKER = "HERMETIC_ENV_CHILD";
const IS_CHILD = process.env[CHILD_MARKER] === "1";

/** A value per variable that changes behaviour if a test can see it. */
const EXPORTED: Record<(typeof HERMETIC_ENV_VARS)[number], string> = {
  ANTHROPIC_API_KEY: "sk-ant-exported-not-real",
  ANTHROPIC_MODEL: "claude-other",
  ANTHROPIC_AUTH_TOKEN: "exported-token-not-real",
  ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
  CAPTURE_BASE_URL: "http://127.0.0.1:4999",
  CAPTURE_HEADED: "1",
  CAPTURE_OUT: "exported-241.webm",
  CAPTURE_PACE_MS: "7",
};

/** Names read as `process.env.X`, `process.env["X"]` or `envOrDefault("X", …)`. */
function envNamesRead(src: string): Set<string> {
  const code = stripComments(src);
  const names = new Set<string>();
  const patterns = [
    /process\.env\.([A-Z][A-Z0-9_]*)/g,
    /process\.env\[\s*["']([A-Z][A-Z0-9_]*)["']\s*\]/g,
    /envOrDefault\(\s*["']([A-Z][A-Z0-9_]*)["']/g,
  ];
  for (const re of patterns) for (const m of code.matchAll(re)) names.add(m[1]);
  return names;
}

function namesReadByRepo(): Set<string> {
  const names = new Set<string>();
  const texts = [
    ...readSourceFiles().map(([, text]) => text),
    ...sourceFiles("scripts").map((rel) => readFileSync(join(ROOT, rel), "utf8")),
  ];
  for (const text of texts) for (const n of envNamesRead(text)) names.add(n);
  return names;
}

/** The variables `new Anthropic()` falls back to, from the installed SDK. */
function namesReadBySdk(): Set<string> {
  const src = readFileSync(join(ROOT, "node_modules", "@anthropic-ai", "sdk", "index.js"), "utf8");
  return new Set([...src.matchAll(/readEnv\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g)].map((m) => m[1]));
}

/** Every test file that mentions `process.env`, this one included. */
function envTouchingTestFiles(): string[] {
  return sourceFiles("test")
    .filter((rel) => rel.endsWith(".test.ts"))
    .filter((rel) => readFileSync(join(ROOT, rel), "utf8").includes("process.env"))
    .sort();
}

function runChild(extraEnv: Record<string, string>): Promise<{ code: number; output: string }> {
  const vitest = join(ROOT, "node_modules", "vitest", "vitest.mjs");
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [vitest, "run", ...envTouchingTestFiles()],
      { cwd: ROOT, env: { ...process.env, ...extraEnv, [CHILD_MARKER]: "1" }, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        resolve({ code, output: `${stdout}\n${stderr}` });
      },
    );
  });
}

describe("the variable list in test/support/hermetic-env-vars.ts (#241)", () => {
  it("the scans find the reads they are meant to find", () => {
    // Floors, so a scope regression cannot make the equality below compare
    // two short sets: one name per read spelling, and the SDK's three.
    const repo = namesReadByRepo();
    for (const n of ["ANTHROPIC_MODEL", "CAPTURE_HEADED", "CAPTURE_PACE_MS"]) {
      expect(repo, n).toContain(n);
    }
    expect([...namesReadBySdk()].sort()).toEqual([
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_BASE_URL",
    ]);
  });

  it("is exactly the set of variables the repo's code and the SDK read", () => {
    const read = [...new Set([...namesReadByRepo(), ...namesReadBySdk()])].sort();
    expect([...HERMETIC_ENV_VARS].sort()).toEqual(read);
  });

  it("vitest.config.ts loads it as a setup file", () => {
    const config = readFileSync(join(ROOT, "vitest.config.ts"), "utf8");
    expect(config).toMatch(/setupFiles:\s*\[\s*"test\/support\/hermetic-env\.ts"\s*\]/);
  });
});

describe("no test sees a variable from the shell (#241)", () => {
  // In the parent run this holds trivially on a clean shell. The child run
  // below loads this file with every variable exported, and that is where
  // it fails if the setup file stops removing one. This file imports the
  // list from a module with no side effects, never the setup file itself,
  // so the import cannot do the removal on the setup file's behalf.
  it.each(HERMETIC_ENV_VARS)("%s is unset when a test file loads", (name) => {
    expect(process.env[name]).toBeUndefined();
  });
});

if (!IS_CHILD) {
  describe("a child vitest run with the variables exported (#241)", () => {
    it("covers the file from the issue and this file", () => {
      const files = envTouchingTestFiles();
      expect(files).toContain("test/anthropic-stream.test.ts");
      expect(files).toContain("test/hermetic-env-241.test.ts");
    });

    it.concurrent("exits 0 with every variable exported to a value", async () => {
      const { code, output } = await runChild(EXPORTED);
      expect(code, output).toBe(0);
    }, 120_000);

    it.concurrent("exits 0 with every variable exported as the empty string", async () => {
      const empty = Object.fromEntries(HERMETIC_ENV_VARS.map((n) => [n, ""]));
      const { code, output } = await runChild(empty);
      expect(code, output).toBe(0);
    }, 120_000);
  });
}
