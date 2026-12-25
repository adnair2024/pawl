import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Build dist/ once before any test file runs. Building it per file raced: one file's tsc
    // rewrote dist/ while another file's test was starting dist/cli.js from it.
    globalSetup: ["test/globalSetup.ts"],
  },
});
