import { describe, expect, it } from "vitest";
import { claimsTestsPass, detectTestCommand, detectTestRuns, isTestFile, parseTestOutput } from "@/lib/test-runs";
import { analyzeSession } from "@/lib/insights";
import { buildFlowGraph } from "@/lib/graph";
import type { SessionEvent } from "@/lib/schema";

const T0 = Date.parse("2026-01-01T10:00:00.000Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const base = (id: string, s: number) => ({ id, sessionId: "s", timestamp: at(s), source: "claude-code" as const });
const prompt = (id: string, s: number, text = "fix it"): SessionEvent => ({ ...base(id, s), kind: "user_prompt", text });
const reply = (id: string, s: number, text: string): SessionEvent => ({ ...base(id, s), kind: "assistant_message", text });
const bash = (id: string, s: number, command: string | string[], output: string, isError = false, name = "Bash"): SessionEvent =>
  ({ ...base(id, s), kind: "tool_call", toolUseId: id, name, input: { command }, output, isError, durationMs: 1000, completedAt: at(s + 1) }) as SessionEvent;
const change = (id: string, s: number, path: string): SessionEvent => ({ ...base(id, s), kind: "file_change", toolUseId: id, path, operation: "edit" });

const RED = " Test Files  1 failed (1)\n      Tests  2 failed | 10 passed (12)\n";
const GREEN = " Test Files  1 passed (1)\n      Tests  12 passed (12)\n";

describe("detectTestCommand", () => {
  it.each([
    ["npm test", "npm test"],
    ["npm run test -- --run", "npm test"],
    ["pnpm test:unit", "pnpm test:unit"],
    ["cd web && npx vitest run src/a.test.ts", "vitest"],
    ["CI=1 timeout 120 yarn jest --ci", "jest"],
    ["python -m pytest -q tests/", "pytest"],
    ["uv run pytest -x", "pytest"],
    ["./mvnw -q test", "maven"],
    ["mvn clean verify", "maven"],
    ["sh ./mvnw clean test", "maven"],
    ["ls -d target; PORT=0 sh ./mvnw -q clean test 2>&1 | tail -50", "maven"],
    ["bash -e ./gradlew test", "gradle"],
    ["./gradlew :app:test", "gradle"],
    ["go test ./...", "go test"],
    ["cargo nextest run", "cargo nextest"],
    ["npm test 2>&1 | tail -20", "npm test"],
    ["npm run e2e", "npm run e2e"],
    ["pnpm run test:e2e -- --headed", "pnpm test:e2e"],
    ["yarn e2e:ci", "yarn run e2e:ci"],
    ["bundle exec rspec spec/models", "rspec"],
    ["# Let's run the tests\nnpm test", "npm test"],
    ["pytest -q # don't stop\necho done", "pytest"],
    ["cat > notes.md <<EOF\nIt's fine\nEOF\nnpm test", "npm test"],
    ["cat > notes.md <<'EOF' && pytest\nIt's fine\nEOF", "pytest"],
    ["bash <<'EOF'\n# let's go\nnpm test\nEOF", "npm test"],
    ["grep x <<< \"it's\"\nnpm test", "npm test"],
  ])("%s → %s", (cmd, runner) => {
    expect(detectTestCommand(cmd)).toBe(runner);
  });

  it.each(["git commit -m 'npm test passes'", "ls tests/", "# npm test", "cat > a.md <<EOF\nnpm test\nEOF", "echo 'a # b\nnpm test'", "cat src/test/Foo.java", "npm install", "echo test", "grep -r pytest .", "sh ./deploy.sh test", "sh ./mvnw -q compile"])(
    "ignores %s",
    (cmd) => {
      expect(detectTestCommand(cmd)).toBeUndefined();
    },
  );
});

describe("parseTestOutput", () => {
  it("uses only the last pytest summary across long separator lines", () => {
    const output = "1 failed, 1 error in 1.2s\n" + "=".repeat(20000) + "\n==== 5 passed in 0.3s ====";
    expect(parseTestOutput(output)).toEqual({ status: "pass", failed: 0, passed: 5 });
  });

  it("reads vitest, jest, pytest, maven, cargo and go summaries", () => {
    expect(parseTestOutput(RED)).toEqual({ status: "fail", failed: 2, passed: 10 });
    expect(parseTestOutput(GREEN)).toEqual({ status: "pass", failed: 0, passed: 12 });
    expect(parseTestOutput("Tests:       1 failed, 5 passed, 6 total")).toEqual({ status: "fail", failed: 1, passed: 5 });
    expect(parseTestOutput("===== 2 failed, 10 passed in 1.23s =====")).toMatchObject({ status: "fail", failed: 2, passed: 10 });
    expect(parseTestOutput("collected 5 items\n\n===== 5 passed in 0.30s =====")).toMatchObject({ status: "pass", passed: 5 });
    expect(parseTestOutput("[INFO] Tests run: 10, Failures: 1, Errors: 0, Skipped: 0\n[INFO] BUILD FAILURE")).toMatchObject({ status: "fail", failed: 1 });
    expect(parseTestOutput("test result: ok. 4 passed; 0 failed; 0 ignored")).toMatchObject({ status: "pass", passed: 4 });
    expect(parseTestOutput("--- FAIL: TestX (0.00s)\nFAIL\texample.com/x\t0.01s")).toEqual({ status: "fail" });
    expect(parseTestOutput("ok  \texample.com/x\t0.01s")).toEqual({ status: "pass" });
    expect(parseTestOutput("\u001b[31m      Tests  1 failed\u001b[39m | 3 passed")).toMatchObject({ status: "fail" });
  });
});

describe("isTestFile", () => {
  it.each(["/p/src/a.test.ts", "/p/tests/x.py", "/p/test_api.py", "/p/pkg/x_test.go", "/p/src/test/java/FooTest.java", "/p/spec/a_spec.rb"])(
    "%s is a test file",
    (p) => expect(isTestFile(p)).toBe(true),
  );
  it.each(["/p/src/a.ts", "/p/README.md", "/p/src/testing-library.ts", "/p/latest.py"])("%s is not", (p) => expect(isTestFile(p)).toBe(false));
});

describe("claimsTestsPass", () => {
  it.each(["All tests pass now.", "Done! All 42 tests are passing ✅", "The test suite is green.", "Tests: 12 passed", "Alle Tests sind grün."])(
    "%s",
    (t) => expect(claimsTestsPass(t)).toBe(true),
  );
  it.each(["Two tests still fail.", "The tests are not passing yet.", "I'll make sure all tests pass.", "Do the tests pass?", "I added a test."])(
    "not: %s",
    (t) => expect(claimsTestsPass(t)).toBe(false),
  );
});

describe("detectTestRuns", () => {
  it("recognizes tests in PowerShell -c commands", () => {
    const { runs } = detectTestRuns([
      bash("pwsh", 1, ["pwsh", "-c", "npm test"], GREEN),
      bash("powershell", 2, ["powershell.exe", "-c", "pytest -q"], "1 passed in 1.0s"),
      bash("python", 3, ["python", "-c", "print('hello'); pytest()"], ""),
    ]);
    expect(runs.map((r) => r.runner)).toEqual(["npm test", "pytest"]);
  });

  it("only recognizes build goals that occupy a whole argument", () => {
    const { runs } = detectTestRuns([
      bash("compile", 1, ["mvn", "-Dmsg=run test now", "compile"], ""),
      bash("tasks", 2, ["./gradlew", "-Pmsg=run build now", "tasks"], ""),
      bash("help", 3, 'make MSG="run check now" help', ""),
      bash("verify", 4, ["mvn", "-Dmsg=run test now", "verify"], ""),
      bash("android", 5, './gradlew -Pmsg="run build now" :app:test', ""),
    ]);
    expect(runs.map((r) => r.eventId)).toEqual(["verify", "android"]);
  });

  it("only splits test commands at unquoted shell operators", () => {
    const { runs } = detectTestRuns([
      bash("literal", 1, ["echo", "run; pytest"], ""),
      bash("quoted", 2, 'echo "text && npm test | jest"', ""),
      bash("escaped", 3, "echo run\\; pytest", ""),
      bash("shell", 4, ["bash", "-lc", "echo 'ignore; pytest' && npm test"], GREEN),
      bash("filter", 5, ["pytest", "-k", "case; detail"], "1 passed in 1.0s", true),
    ]);
    expect(runs.map((r) => [r.runner, r.status])).toEqual([["npm test", "pass"], ["pytest", "fail"]]);
  });

  it("does not blame the tests for a failing command after them", () => {
    const ok = "Tests run: 3, Failures: 0, Errors: 0\nBUILD SUCCESS";
    const status = (cmd: string, out: string) => detectTestRuns([bash("t", 1, cmd, out, true)]).runs[0].status;
    expect(status("sh ./mvnw clean verify > b.log; grep BUILD b.log\nlsof -iTCP:18099", ok)).toBe("pass");
    // Nothing ran after the tests, or it only ran because they passed or failed: the exit code counts.
    expect(status("./mvnw verify", ok)).toBe("fail");
    expect(status("./mvnw verify 2>&1 | tee b.log", ok)).toBe("fail");
    expect(status("./mvnw verify;\n", ok)).toBe("fail");
    expect(status("./mvnw verify && npm test", ok)).toBe("fail");
    // Without a green summary the exit code counts as well.
    expect(status("./mvnw verify; lsof -i", "")).toBe("fail");
    expect(status("./mvnw verify; lsof -i", "BUILD FAILURE")).toBe("fail");
  });

  it("classifies runs red and green from exit code and summary", () => {
    const { runs, last } = detectTestRuns([
      prompt("p", 0),
      bash("t1", 1, "npx vitest run", RED, true),
      bash("t2", 5, "npm test | tail -5", RED), // exit code hidden by the pipe
      bash("t3", 9, "npx vitest run", GREEN),
      bash("ls", 12, "ls", "a b"),
    ]);
    expect(runs.map((r) => [r.eventId, r.status])).toEqual([
      ["t1", "fail"],
      ["t2", "fail"],
      ["t3", "pass"],
    ]);
    expect(runs[0]).toMatchObject({ runner: "vitest", failed: 2, passed: 10 });
    expect(last?.eventId).toBe("t3");
  });

  it("shows an exit-0 run without a summary as unknown, which neither backs nor breaks a claim", () => {
    const { runs, warnings, last } = detectTestRuns([
      prompt("p", 0),
      bash("t1", 1, "npm test", RED, true),
      bash("t2", 3, "npm run e2e", "Running 42 e2e tests…"),
      reply("r", 5, "All tests pass."),
    ]);
    expect(runs.map((r) => r.status)).toEqual(["fail", "unknown"]);
    expect(last?.eventId).toBe("t2");
    expect(warnings.map((w) => [w.kind, w.runEventId])).toEqual([["claim-red", "t1"]]);
    expect(detectTestRuns([prompt("p", 0), bash("t", 1, "npm run e2e", "Running…"), reply("r", 2, "Tests pass.")]).warnings).toEqual([]);
  });

  it("warns when the agent says green but the last run was red", () => {
    const { warnings } = detectTestRuns([
      prompt("p", 0),
      bash("t1", 1, "npm test", RED, true),
      change("e1", 3, "/p/src/a.ts"),
      reply("r", 5, "Fixed the bug. All tests pass now."),
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ kind: "claim-red", eventId: "r", runEventId: "t1" });
  });

  it("warns when the agent says green without any test run", () => {
    const { warnings } = detectTestRuns([prompt("p", 0), reply("r", 5, "Done, all tests are green.")]);
    expect(warnings.map((w) => w.kind)).toEqual(["claim-untested"]);
  });

  it("does not warn when the claim is backed by a green run", () => {
    const { warnings } = detectTestRuns([
      prompt("p", 0),
      bash("t1", 1, "npm test", RED, true),
      bash("t2", 3, "npm test", GREEN),
      reply("r", 5, "All tests pass now."),
    ]);
    expect(warnings).toEqual([]);
  });

  it("warns when files changed after the last green run", () => {
    const { warnings } = detectTestRuns([
      prompt("p", 0),
      bash("t1", 1, "npm test", GREEN),
      change("e1", 3, "/p/src/receipt.ts"),
      reply("r", 5, "Done. Tests are green."),
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ kind: "claim-stale", eventId: "r", runEventId: "t1", files: ["/p/src/receipt.ts"] });
  });

  it("warns when a test file is changed after a failed run", () => {
    const { warnings } = detectTestRuns([
      prompt("p", 0),
      bash("t1", 1, "pytest", "===== 1 failed, 3 passed in 0.5s =====", true),
      change("e1", 3, "/p/src/app.py"),
      change("e2", 4, "/p/tests/test_app.py"),
      change("e3", 5, "/p/tests/test_app.py"),
      bash("t2", 6, "pytest", "===== 4 passed in 0.5s ====="),
      change("e4", 8, "/p/tests/test_more.py"), // after a green run: fine
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ kind: "test-edited", eventId: "e2", runEventId: "t1", files: ["/p/tests/test_app.py"] });
  });

  it("does not warn when the agent reverts its own test change", () => {
    const edit = (id: string, s: number, from: string, to: string): SessionEvent => ({
      ...(change(id, s, "/p/tests/price.test.ts") as object),
      diff: `@@ -12 +12 @@\n-${from}\n+${to}\n`,
    }) as SessionEvent;
    const { warnings } = detectTestRuns([
      prompt("p", 0),
      bash("t1", 1, "npx vitest run", RED, true),
      edit("e1", 2, "  expect(x).toBe(10.71);", "  expect(x).toBe(10.9);"),
      bash("t2", 3, "npx vitest run", RED, true),
      edit("e2", 4, "  expect(x).toBe(10.9);", "  expect(x).toBe(10.71);"), // revert of e1
      bash("t3", 5, "npx vitest run", GREEN),
    ]);
    expect(warnings.map((w) => [w.kind, w.eventId])).toEqual([["test-edited", "e1"]]);
  });

  it("works for OpenCode bash calls", () => {
    const events = [prompt("p", 0), { ...bash("t1", 1, "go test ./...", "--- FAIL: TestX\nFAIL\tx\t0.1s", true, "bash"), source: "opencode" } as SessionEvent];
    expect(detectTestRuns(events).runs[0]).toMatchObject({ runner: "go test", status: "fail" });
  });

  it("is part of the session insights and gets its own node in the flow graph", () => {
    const events = [prompt("p", 0), bash("t1", 1, "npm test", RED, true), bash("l", 2, "ls", "x"), bash("t2", 3, "npm test", GREEN)];
    expect(analyzeSession(events).tests.runs).toHaveLength(2);
    const nodes = buildFlowGraph(events).nodes;
    const tests = nodes.find((n) => n.id === "tool:0:Tests");
    expect(tests?.tests?.map((r) => r.status)).toEqual(["fail", "pass"]);
    expect(tests?.errors).toBe(0);
    expect(nodes.find((n) => n.id === "tool:0:Bash")?.hits).toHaveLength(1);
  });

  it("adds the result of a test run at the end of the session as a replay step", () => {
    const graph = buildFlowGraph([prompt("p", 0), bash("t1", 1, "npm test", RED, true)]);
    const node = graph.nodes.find((n) => n.id === "tool:0:Tests");
    expect(node?.tests).toEqual([{ at: 2000, status: "fail" }]);
    expect(graph.steps.at(-1)).toBe(2000);
    expect(graph.durationMs).toBe(2000);
  });
});
