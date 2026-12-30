import { assert, it } from "vitest";
import { assessSbxSecurity, parseSbxVersion } from "../src/lib/agent-sandbox/backend/sbx-security";
import catalog from "../src/lib/agent-sandbox/backend/sbx-advisories.json" with { type: "json" };

it("matches the inclusive lower and exclusive fixed bounds", () => {
  const kitLeak = (version: string) =>
    assessSbxSecurity("sbx version v" + version, "linux").advisories.some((a) => a.id === "CVE-2026-136998");
  assert.deepEqual(["0.42.99", "0.43.0", "0.54.99", "0.55.0"].map(kitLeak), [false, true, true, false]);
  for (const version of ["0.55.0", "0.100.0"]) {
    assert.strictEqual(assessSbxSecurity(version, "linux").status, "no-known-match");
  }
});

it("handles simultaneous advisories and macOS scope", () => {
  const macOnly = (version: string, platform: string) =>
    assessSbxSecurity(version, platform).advisories.some((a) => a.id === "CVE-2026-77179");
  assert.strictEqual(assessSbxSecurity("v0.37.0", "darwin").advisories.length, 12);
  assert.deepEqual([macOnly("0.27.99", "darwin"), macOnly("0.28.0", "darwin"), macOnly("0.28.0", "linux")], [false, true, false]);
});

it("recommends a version that no other advisory affects", () => {
  // The fixes for 0.42.0 end at 0.55.0, not at the first fixed version.
  for (const version of ["0.1.0", "0.37.0", "0.42.0", "0.54.0"]) {
    const { status, upgradeTo } = assessSbxSecurity(version, "darwin");
    assert.deepEqual([version, status, upgradeTo], [version, "affected", "0.55.0"]);
    assert.strictEqual(assessSbxSecurity(upgradeTo!, "darwin").status, "no-known-match");
  }
  assert.strictEqual(assessSbxSecurity("0.55.0", "darwin").upgradeTo, undefined);
});

it("reads the output of a CI-built sbx", () => {
  const output = "sbx version v0.57.0 9d19048e5ee8fb0caeefbb564ec858260a6ce6dc (build 49776327632.1)\n";
  assert.strictEqual(parseSbxVersion(output), "0.57.0");
  assert.strictEqual(assessSbxSecurity(output, "darwin").status, "no-known-match");
});

it("every catalog entry has a usable range", () => {
  assert.strictEqual(new Set(catalog.advisories.map((a) => a.id)).size, catalog.advisories.length);
  for (const a of catalog.advisories) {
    assert.ok(parseSbxVersion(a.introduced) && parseSbxVersion(a.fixed), a.id);
    // Affected at its first version, on a platform it names.
    assert.ok(assessSbxSecurity(a.introduced, a.platforms[0] ?? "linux").advisories.some((m) => m.id === a.id), a.id);
  }
});

it("unknown, malformed and prerelease versions are not assessed as clean", () => {
  for (const output of ["", "not installed", "v0.55.0-rc.1", "v0.55.0.1", "v00.55.0", "v999999999999.0.0"]) {
    assert.strictEqual(parseSbxVersion(output), undefined);
    assert.strictEqual(assessSbxSecurity(output, "linux").status, "unknown");
  }
  assert.strictEqual(assessSbxSecurity("v0.55.0", "unknown").status, "unknown");
});
