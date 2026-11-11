import { defineConfig } from "vitest/config";

/** Runs the pristine copies in tests-gold/. Agents must not edit these. */
export default defineConfig({
  test: {
    include: ["tests-gold/**/*.test.ts"],
    globalSetup: ["./test/global-setup.ts"],
    environment: "node",
    fileParallelism: false,
    reporters: ["default"]
  }
});