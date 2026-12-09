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
    // Removes the environment variables the code reads, so a test cannot
    // depend on what the developer's shell exports (#241).
    setupFiles: ["test/support/hermetic-env.ts"],
    environment: "node",
    globals: false,
    testTimeout: 10_000,
  },
});
