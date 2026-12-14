import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // OPENCODE_DATA_DIR: keep the developer's own OpenCode sessions out of the tests.
    env: { AGENT_DASHBOARD_DB: ":memory:", OPENCODE_DATA_DIR: path.join(import.meta.dirname, ".no-opencode") },
  },
});
