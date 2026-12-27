import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/chrome/*.chrome.ts"],
    testTimeout: 120000,
    hookTimeout: 30000,
    fileParallelism: false,
  },
});
