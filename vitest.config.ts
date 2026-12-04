import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(__dirname, "."),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    // Removes the ANTHROPIC_* and CAPTURE_* variables before each test file,
    // so the suite does not depend on what the shell exports (#241).
    setupFiles: ["test/support/hermetic-env.ts"],
    globals: false,
    testTimeout: 10_000,
  },
});
