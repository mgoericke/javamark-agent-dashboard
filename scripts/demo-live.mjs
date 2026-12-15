#!/usr/bin/env node
/**
 * Plays synthetic Claude Code sessions in real time (made-up projects, no real data):
 * transcript lines are appended as if the agents were working right now, so Agent
 * Live and Agent Pulse have something to show in demos and screenshots.
 *
 *   node scripts/demo-live.mjs .demo/live/projects [--speed 2] [--once]
 *
 * --speed compresses the scripted time (default 2). Without --once the sessions start
 * over with new ids a little after they finished.
 */
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { session } from "./demo-dsl.mjs";

const args = process.argv.slice(2);
const out = path.resolve(args.find((a) => !a.startsWith("--") && !/^\d/.test(a)) ?? ".demo/live/projects");
const speedArg = args.indexOf("--speed");
const SPEED = speedArg >= 0 ? Number(args[speedArg + 1]) || 2 : 2;
const ONCE = args.includes("--once");

const RED = " ❯ tests/coupon.test.ts (7 tests | 2 failed)\n   × rejects an expired coupon\n   × caps the discount at the cart total\n\n Test Files  1 failed | 3 passed (4)\n      Tests  2 failed | 31 passed (33)";
const GREEN = " ✓ tests/coupon.test.ts (7 tests)\n ✓ tests/cart.test.ts (12 tests)\n ✓ tests/checkout.test.ts (9 tests)\n ✓ tests/price.test.ts (6 tests)\n\n Test Files  4 passed (4)\n      Tests  34 passed (34)";
const BUILD_ERROR = "src/export.ts(31,9): error TS2345: Argument of type 'Date | null' is not assignable to parameter of type 'Date'.";

/** The scripted sessions; `start` is now, so their transcripts look live. */
function scripts(now) {
  const iso = (s) => new Date(now + s * 1000).toISOString();
  const shop = session({ id: randomUUID(), out, cwd: "/home/dev/shop-api", title: "Add coupon codes to checkout", start: iso(-20), branch: "feat/coupons" })
    .prompt("Add coupon codes to the checkout: percentage and fixed amount, with an expiry date. Cover it with tests.")
    .think("I need to find where the cart total is computed and where checkout validates the request.")
    .subagent("Explore", "Find the checkout flow", "Where is the cart total computed and where does POST /checkout validate its body?", (s) =>
      s
        .tool("Glob", { pattern: "src/**/*.ts" }, "src/cart.ts\nsrc/price.ts\nsrc/routes/checkout.ts\nsrc/db.ts", { secs: 1 })
        .tool("Grep", { pattern: "total\\(", path: "src" }, "src/cart.ts:22\nsrc/routes/checkout.ts:40", { secs: 1 })
        .tool("Read", { file_path: "/home/dev/shop-api/src/cart.ts" }, "export function total(cart) { … }", { secs: 1 })
        .tool("Read", { file_path: "/home/dev/shop-api/src/routes/checkout.ts" }, "checkout.post(\"/\", …)", { secs: 1 })
        .say("The total is computed in src/cart.ts; checkout validates with zod in src/routes/checkout.ts."),
      "Cart total: src/cart.ts total(). POST /checkout validates its body with zod in src/routes/checkout.ts and calls total() before charging.",
    )
    .read("src/cart.ts")
    .read("src/price.ts")
    .say("I'll add a coupons module, apply the discount in total() and accept an optional code in checkout.")
    .write("src/coupons.ts", "export interface Coupon { code: string; kind: \"percent\" | \"fixed\"; value: number; expiresAt: Date }\n\nexport function applyCoupon(total: number, c: Coupon, now = new Date()) {\n  if (c.expiresAt < now) throw new Error(\"coupon expired\");\n  const off = c.kind === \"percent\" ? total * c.value / 100 : c.value;\n  return Math.round((total - off) * 100) / 100;\n}\n")
    .edit("src/cart.ts", 22, ["export function total(cart: Cart) {", "  return sum(cart.items);"], ["export function total(cart: Cart, coupon?: Coupon) {", "  const t = sum(cart.items);", "  return coupon ? applyCoupon(t, coupon) : t;"])
    .edit("src/routes/checkout.ts", 12, ["  items: z.array(Item),"], ["  items: z.array(Item),", "  coupon: z.string().optional(),"])
    .write("tests/coupon.test.ts", "import { applyCoupon } from \"../src/coupons\";\n\nit(\"takes 10 percent off\", () => {\n  expect(applyCoupon(50, { code: \"TEN\", kind: \"percent\", value: 10, expiresAt: future })).toBe(45);\n});\n")
    .bash("npx vitest run", RED, { secs: 6, error: true })
    .think("Two failures: the expiry check compares against the wrong clock in tests, and a fixed coupon can push the total below zero.")
    .read("tests/coupon.test.ts")
    .edit("src/coupons.ts", 4, ["  const off = c.kind === \"percent\" ? total * c.value / 100 : c.value;", "  return Math.round((total - off) * 100) / 100;"], ["  const off = c.kind === \"percent\" ? total * c.value / 100 : Math.min(c.value, total);", "  return Math.max(0, Math.round((total - off) * 100) / 100);"])
    .edit("src/coupons.ts", 3, ["  if (c.expiresAt < now) throw new Error(\"coupon expired\");"], ["  if (c.expiresAt.getTime() <= now.getTime()) throw new CouponError(\"expired\");"])
    .bash("npx vitest run", GREEN, { secs: 6 })
    .say("Coupons work: percent and fixed amounts, capped at the cart total, rejected after expiry. All 34 tests pass.")
    .prompt("Nice. Also show the applied coupon on the receipt.")
    .read("src/receipt.ts")
    .edit("src/receipt.ts", 18, ["  lines.push(`Total: ${total.toFixed(2)}`);"], ["  if (coupon) lines.push(`Coupon ${coupon.code}: −${discount.toFixed(2)}`);", "  lines.push(`Total: ${total.toFixed(2)}`);"])
    .bash("npx vitest run", GREEN, { secs: 6 })
    .say("The receipt lists the coupon code and the discount above the total. Tests are green.");

  const ci = session({ id: randomUUID(), out, cwd: "/home/dev/data-pipeline", title: "Make the nightly export build again", start: iso(-30), branch: "fix/export" })
    .prompt("The nightly export job fails to build since the date refactoring. Fix it.")
    .bash("npm run build", BUILD_ERROR, { secs: 7, error: true })
    .read("src/export.ts")
    .bash("npm run build", BUILD_ERROR, { secs: 7, error: true })
    .tool("Grep", { pattern: "lastRunAt", path: "src" }, "src/export.ts:31\nsrc/state.ts:8", { secs: 1 })
    .read("src/state.ts")
    .bash("npm run build", BUILD_ERROR, { secs: 7, error: true })
    .think("Same error three times. lastRunAt is null on the very first run; I have to handle that instead of rebuilding.")
    .edit("src/export.ts", 31, ["    since: state.lastRunAt,"], ["    since: state.lastRunAt ?? new Date(0),"])
    .bash("npm run build", "Build succeeded in 6.1s", { secs: 7 })
    .bash("npm test", "Tests: 48 passed, 48 total", { secs: 9 })
    .say("Fixed: the first run had no lastRunAt. The export now starts from the epoch in that case. Build and 48 tests pass.")
    .prompt("Run the export once against the staging bucket.")
    .bash("npm run export -- --env staging", "Exported 12,408 rows to s3://staging-exports/2026-12-15.csv", { secs: 24 })
    .say("Done: 12,408 rows exported to the staging bucket.");
  return [shop, ci];
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function play() {
  const now = Date.now();
  const sessions = scripts(now).map((s) => s.data());
  // One timeline over all sessions: [time, session, file, line].
  const items = [];
  for (const s of sessions) {
    mkdirSync(s.dir, { recursive: true });
    const main = path.join(s.dir, `${s.lines[0].sessionId}.jsonl`);
    writeFileSync(main, JSON.stringify({ type: "ai-title", aiTitle: s.title, sessionId: s.lines[0].sessionId }) + "\n");
    for (const l of s.lines) items.push({ at: Date.parse(l.timestamp), file: main, line: l });
    for (const [agentId, sub] of Object.entries(s.subagents)) {
      const sdir = path.join(s.dir, s.lines[0].sessionId, "subagents");
      mkdirSync(sdir, { recursive: true });
      const file = path.join(sdir, `agent-${agentId}.jsonl`);
      writeFileSync(file, "");
      for (const l of sub) items.push({ at: Date.parse(l.timestamp), file, line: l });
    }
  }
  items.sort((a, b) => a.at - b.at);
  const t0 = items[0].at;
  const wall0 = Date.now();
  for (const it of items) {
    const due = wall0 + (it.at - t0) / SPEED;
    const wait = due - Date.now();
    if (wait > 0) await sleep(wait);
    appendFileSync(it.file, JSON.stringify({ ...it.line, timestamp: new Date().toISOString() }) + "\n");
  }
  console.log(`demo-live: round finished (${sessions.length} sessions)`);
}

console.log(`demo-live: streaming sessions into ${out} (speed ${SPEED}×)`);
do {
  await play();
  if (!ONCE) await sleep(45_000);
} while (!ONCE);
