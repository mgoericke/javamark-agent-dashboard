import { expect, it } from "vitest";
import { assessSbxSecurity, parseSbxVersion } from "../src/lib/agent-sandbox/backend/sbx-security";

it("matches the inclusive lower and exclusive fixed bounds", () => {
  for (const version of ["0.43.0", "0.54.99"]) {
    expect(assessSbxSecurity("sbx version v" + version, "linux").advisories[0]?.id).toBe("CVE-2026-136998");
  }
  for (const version of ["0.42.0", "0.55.0", "0.100.0"]) {
    expect(assessSbxSecurity(version, "linux").status).toBe("no-known-match");
  }
});

it("respects host platform and overlapping advisory ranges", () => {
  expect(assessSbxSecurity("v0.37.0", "darwin").advisories.map(a => a.id)).toEqual(["CVE-2026-77179", "CVE-2026-79994"]);
  expect(assessSbxSecurity("v0.37.0", "linux").advisories.map(a => a.id)).toEqual(["CVE-2026-79994"]);
  expect(assessSbxSecurity("0.28.0", "darwin").status).toBe("affected");
  expect(assessSbxSecurity("0.27.99", "darwin").status).toBe("no-known-match");
});

it("does not interpret missing, malformed or prerelease version as safe", () => {
  for (const output of ["", "not installed", "v0.55.0-rc.1", "v0.55.0.1", "v00.55.0", "v999999999999.0.0"]) {
    expect(parseSbxVersion(output)).toBeUndefined();
    expect(assessSbxSecurity(output, "linux").status).toBe("unknown");
  }
  expect(assessSbxSecurity("v0.55.0", "unknown").status).toBe("unknown");
});
