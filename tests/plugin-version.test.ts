import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

describe("plugin version", () => {
  it("matches package.json (run node scripts/sync-plugin-version.mjs)", () => {
    const { version } = read("package.json");
    expect(read("plugin/.claude-plugin/plugin.json").version).toBe(version);
    expect(read(".claude-plugin/marketplace.json").plugins.map((p: { version: string }) => p.version)).toEqual([version]);
  });
});
