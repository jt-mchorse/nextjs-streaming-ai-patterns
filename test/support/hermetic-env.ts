/**
 * Vitest setup file: the suite does not read the developer's shell (#241).
 *
 * `vitest.config.ts` lists this file under `setupFiles`, so it is evaluated
 * in every worker before each test file is loaded. It deletes every variable
 * in `HERMETIC_ENV_VARS`. A test that needs one of them sets it itself.
 *
 * The removal runs once per test file, at load, and not in a `beforeEach`:
 * `test/page-mode-matches-route.test.ts` sets its key in a `beforeAll`, and a
 * per-test removal would delete it again before the first test ran.
 */
import { HERMETIC_ENV_VARS } from "./hermetic-env-vars";

for (const name of HERMETIC_ENV_VARS) delete process.env[name];
