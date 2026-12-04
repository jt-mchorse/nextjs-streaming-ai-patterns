/**
 * Vitest setup file: the suite does not read the developer's shell (#241).
 *
 * `npm test` is documented as hermetic, and it was hermetic against
 * `ANTHROPIC_API_KEY` only because every test that looked at the key happened
 * to clear it first. One block in `anthropic-stream.test.ts` did not clear
 * `ANTHROPIC_MODEL`, so `export ANTHROPIC_MODEL=...` in a shell turned the
 * suite red. Clearing per test is a rule each new test has to remember; this
 * file removes the variables once, before a test file's own code runs, so a
 * test that wants one sets it itself.
 *
 * Module scope, not `beforeEach`: the four `stream-text-live-*` files set the
 * key and base URL in `beforeAll`, and a setup-file `beforeEach` runs after
 * that and would delete them again.
 *
 * The list lives in `hermetic-env-vars.ts`, apart from this file, so a test can
 * import the names without also running the deletion below.
 */
import { HERMETIC_ENV_VARS } from "./hermetic-env-vars";

for (const name of HERMETIC_ENV_VARS) delete process.env[name];
