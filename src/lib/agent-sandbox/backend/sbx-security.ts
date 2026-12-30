// Copied from javamark-agent-sandbox (web-ui/src/backend/sbx-security.ts, commit 0df5db5a7bef), Copyright 2026 Mark Göricke.
// Licensed under the Apache License 2.0, see LICENSE and NOTICE.md in src/lib/agent-sandbox.
// Only this header was added.

import catalog from "./sbx-advisories.json" with { type: "json" };

export interface SbxAdvisory {
  id: string;
  title: string;
  introduced: string;
  fixed: string;
  platforms: string[];
}

export interface SbxSecurityStatus {
  status: "affected" | "no-known-match" | "unknown";
  version?: string;
  reviewed: string;
  advisories: SbxAdvisory[];
  /** First version without a catalog match. Set only when the installed one is affected. */
  upgradeTo?: string;
}

/** Only stable versions are evaluated. Never truncate a prerelease to a stable version. */
function parts(version: string): number[] | undefined {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) return;
  const nums = version.split(".").map(Number);
  return nums.every((n) => n <= 2147483647) ? nums : undefined;
}

export function parseSbxVersion(output: string): string | undefined {
  const match = output.match(/(?:^|\s)v?(\d+\.\d+\.\d+[^\s]*)(?=\s|$)/);
  return match && parts(match[1]) ? match[1] : undefined;
}

function compare(a: number[], b: number[]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** A local snapshot, not an exhaustive vulnerability scan or a live feed. */
export function assessSbxSecurity(output: string, platform: string = process.platform): SbxSecurityStatus {
  const version = parseSbxVersion(output);
  const base = { version, reviewed: catalog.reviewed, advisories: [] as SbxAdvisory[] };
  const installed = version && parts(version);
  if (!installed) return { ...base, status: "unknown" };
  const knownPlatform = ["darwin", "linux", "win32"].includes(platform);
  const matches = (v: number[]) => catalog.advisories.filter((a) =>
    (!a.platforms.length || !knownPlatform || a.platforms.includes(platform)) &&
    compare(v, parts(a.introduced)!) >= 0 && compare(v, parts(a.fixed)!) < 0,
  );
  const advisories = matches(installed);
  // The fix for one advisory can lie in the range of the next, so go on until nothing matches.
  let target = installed;
  for (let left = advisories; left.length; left = matches(target)) {
    target = left.map((a) => parts(a.fixed)!).reduce((a, b) => (compare(a, b) > 0 ? a : b));
  }
  if (advisories.length) return { ...base, advisories, status: "affected", upgradeTo: target.join(".") };
  return { ...base, status: knownPlatform ? "no-known-match" : "unknown" };
}
