/**
 * The environment variables `test/support/hermetic-env.ts` removes before each
 * test file (#241).
 *
 * Written out rather than scanned because the setup file is loaded once per
 * test file. `test/hermetic-env.test.ts` derives the same set from the source
 * and from the installed Anthropic SDK and fails if the two differ.
 *
 * This module only declares the list. Importing it changes nothing, which is
 * what lets that test check the environment it was started with.
 */
export const HERMETIC_ENV_VARS = [
  // Read by `lib/anthropic-stream.ts`.
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  // Read by the Anthropic SDK inside `new Anthropic()`.
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  // Read by `scripts/capture_demo.ts`'s `readOptions()`.
  "CAPTURE_BASE_URL",
  "CAPTURE_HEADED",
  "CAPTURE_OUT",
  "CAPTURE_PACE_MS",
] as const;
