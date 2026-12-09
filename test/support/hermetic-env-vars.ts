/**
 * Every environment variable the repo's code, its capture script, or the
 * Anthropic SDK constructor reads (#241).
 *
 * `test/support/hermetic-env.ts` removes these before each test file loads.
 * `test/hermetic-env-241.test.ts` checks the list against the source and
 * fails when the code starts reading a variable that is not here.
 *
 * This module only holds the list. Importing it changes nothing, which is
 * what lets the test import it without doing the setup file's work for it.
 */
export const HERMETIC_ENV_VARS = [
  // lib/anthropic-stream.ts
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  // read inside `new Anthropic()` by @anthropic-ai/sdk
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  // scripts/capture_demo.ts
  "CAPTURE_BASE_URL",
  "CAPTURE_HEADED",
  "CAPTURE_OUT",
  "CAPTURE_PACE_MS",
] as const;
