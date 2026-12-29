/**
 * Agent Health: test runs.
 *
 * Test runs are shell tool calls (Claude Code `Bash`, OpenCode `bash`/`shell`, Codex `exec_command`)
 * whose command runs a test suite. They get their own event type in the UI with
 * a red/green marker, and two checks build on them:
 *
 * - Unbacked claim: the agent says the tests pass, but the last test run before
 *   that was red, there was no test run at all, or files changed after the last
 *   green run.
 * - Test edited after a failure: a test run failed and the agent then changed a
 *   test file before running the tests again.
 *
 * Detection works on the shared event schema, so all agent
 * sessions are treated alike. Everything here is a heuristic.
 */
import type { FileChangeEvent, SessionEvent, TestOutcome, ToolCallEvent } from "./schema";
import { SHELL_TOOLS, shellCommand } from "./shell-files";

/** "unknown": exit code 0, but no runner summary that says how the tests went. */
export type TestStatus = "pass" | "fail" | "unknown" | "running";

export interface TestRun {
  /** Tool call event id. */
  eventId: string;
  toolUseId: string;
  agentId?: string;
  /** Short name of the runner, e.g. "vitest", "pytest", "npm test". */
  runner: string;
  command: string;
  status: TestStatus;
  passed?: number;
  failed?: number;
  /** Ms since session start. */
  at: number;
}

export type TestWarningKind = "claim-red" | "claim-untested" | "claim-stale" | "test-edited";

export interface TestWarning {
  kind: TestWarningKind;
  /** Event the warning is attached to (the claiming reply, or the first test file change). */
  eventId: string;
  /** One line for the UI. */
  label: string;
  detail: string;
  /** The test run the warning refers to, if any. */
  runEventId?: string;
  /** Test-edited: the changed test files. */
  files?: string[];
  /** Ms since session start. */
  at: number;
}

export interface TestInsights {
  runs: TestRun[];
  warnings: TestWarning[];
  /** Last finished run of the main agent or any subagent. */
  last?: TestRun;
}

/** Runner patterns, matched against one command segment (env vars and wrappers stripped). */
const RUNNERS: { re: RegExp; name: (m: RegExpMatchArray) => string }[] = [
  {
    re: /^(npm|pnpm|yarn|bun)\s+(?:run\s+)?((?:test|e2e|spec|unit|integration|it|cypress|playwright)(?:[:-][\w:-]+)?|t)(?:\s|$)/,
    name: (m) => `${m[1]}${m[2] === "t" || m[2].startsWith("test") ? " " : " run "}${m[2]}`,
  },
  { re: /^(?:npx|pnpm\s+(?:exec|dlx)|yarn\s+(?:exec|dlx)|bunx|bun\s+x)\s+(vitest|jest|mocha|ava|playwright\s+test|cypress\s+run)\b/, name: (m) => m[1] },
  { re: /^(?:\.\/)?(?:node_modules\/\.bin\/)?(vitest|jest|mocha|ava)(?:\s|$)/, name: (m) => m[1] },
  { re: /^(?:yarn|pnpm|bun)\s+(vitest|jest|mocha)(?:\s|$)/, name: (m) => m[1] },
  { re: /^bun\s+test\b/, name: () => "bun test" },
  { re: /^deno\s+test\b/, name: () => "deno test" },
  { re: /^node\s+--test\b/, name: () => "node --test" },
  { re: /^(?:python3?\s+-m\s+|uv\s+run\s+|poetry\s+run\s+|pipenv\s+run\s+|hatch\s+run\s+)?(pytest|py\.test|tox|nox)\b/, name: (m) => m[1] },
  { re: /^python3?\s+-m\s+unittest\b/, name: () => "unittest" },
  { re: /^(?:\.\/)?(mvnw?|mvnd)\b.*\s(test|verify|install|integration-test)(?:\s|$)/, name: () => "maven" },
  { re: /^(?:\.\/)?(gradlew?)\b.*\s(?:\S*:)?(test|check|build|\w*[Tt]est)(?:\s|$)/, name: () => "gradle" },
  { re: /^go\s+test\b/, name: () => "go test" },
  { re: /^cargo\s+(test|nextest)\b/, name: (m) => `cargo ${m[1]}` },
  { re: /^dotnet\s+test\b/, name: () => "dotnet test" },
  { re: /^(?:bundle\s+exec\s+)?(rspec|rake\s+test|rails\s+test)\b/, name: (m) => m[1] },
  { re: /^(?:\.\/)?(?:vendor\/bin\/)?(phpunit|pest)\b/, name: (m) => m[1] },
  { re: /^mix\s+test\b/, name: () => "mix test" },
  { re: /^swift\s+test\b/, name: () => "swift test" },
  { re: /^flutter\s+test\b/, name: () => "flutter test" },
  { re: /^make\s+(?:\S+\s+)*(test|check)(?:\s|$)/, name: () => "make test" },
];

/** Strips `FOO=1`, `timeout 60`, `time`, `sh` (as in `sh ./mvnw test`) etc. in front of a command. */
function stripPrefix(segment: string): string {
  let s = segment.trim().replace(/^[({]\s*/, "");
  for (;;) {
    const next = s
      .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, "")
      .replace(/^(?:env|time|nice|command|exec|sudo|xvfb-run)\s+/, "")
      .replace(/^timeout\s+(?:-\S+\s+)*\S+\s+/, "")
      .replace(/^(?:sh|bash|zsh|dash)\s+(?:-[a-z]+\s+)*(?=[\w./])/, "");
    if (next === s) return s;
    s = next;
  }
}

/**
 * What can hold quotes or operators that aren't shell syntax, leftmost first:
 * an escaped character, a comment, a heredoc (delimiter, rest of its line, body), a quoted value.
 */
const SHELL_LITERAL =
  /\\.|(?<![^\s;&|(])#[^\n]*|(?<!<)<<-?[ \t]*(["']?)([\w.-]+)\1([^\n]*)\n((?:[^\n]*\n)*?)[ \t]*\2(?=\r?\n|$)|'[^']*'?|"(?:[^"\\]|\\.)*"?/gs;

/** Blanks literals, so an apostrophe in a comment or heredoc doesn't hide the commands after it. */
function shellSyntax(command: string): string {
  return command.replace(SHELL_LITERAL, (match, _quote, delimiter, rest, body, offset: number) => {
    if (match.startsWith("#")) return "";
    if (delimiter === undefined) return "_";
    // The body is data, unless a shell reads it: `bash <<EOF`.
    const reader = command.slice(command.lastIndexOf("\n", offset) + 1, offset);
    const script = /(?:^|[\s;&|/])(?:sh|bash|zsh|dash|ssh)\s[^;&|]*$/.test(reader);
    return ` ${shellSyntax(rest)}${script ? `\n${shellSyntax(body)}` : ""}`;
  });
}

/** A quoted value can contain both shell operators and words like "test".
 * Keep its place in the argument list without matching anything inside it. */
function shellSegments(command: string, statementsOnly = false): string[] {
  return shellSyntax(command).split(statementsOnly ? /[;\n]/ : /&&|[;|\n]/);
}

/** Returns the runner name if the shell command runs tests. */
export function detectTestCommand(command: string): string | undefined {
  for (const segment of shellSegments(command)) {
    const s = stripPrefix(segment);
    for (const r of RUNNERS) {
      const m = s.match(r.re);
      if (m) return r.name(m);
    }
  }
  return undefined;
}

/** True if another command runs after the last test run whatever its result, so the exit code is not the tests'. */
function exitCodeIsFromLaterCommand(command: string): boolean {
  const statements = shellSegments(command, true).filter((s) => s.trim());
  const last = statements.findLastIndex((s) => detectTestCommand(s) !== undefined);
  return last >= 0 && last < statements.length - 1;
}

const num = (s: string | undefined) => (s === undefined ? undefined : Number(s));

/** Reads pass/fail and counts from common test runner summaries. */
export function parseTestOutput(output: string): TestOutcome {
  // Strip ANSI colors.
  const text = output.replace(/\u001b\[[0-9;]*m/g, "");
  let m: RegExpMatchArray | null;
  // vitest: "Tests  2 failed | 10 passed (12)"
  if ((m = text.match(/^[ \t]*Tests\s+(?:(\d+) failed)?(?:\s*\|\s*)?(?:(\d+) passed)?/m)) && (m[1] || m[2])) {
    const failed = num(m[1]) ?? 0;
    return { status: failed > 0 ? "fail" : "pass", failed, passed: num(m[2]) ?? 0 };
  }
  // jest: "Tests:       1 failed, 5 passed, 6 total"
  if ((m = text.match(/^Tests:\s+(?:(\d+) failed,\s*)?(?:\d+ skipped,\s*)?(?:\d+ todo,\s*)?(?:(\d+) passed,\s*)?\d+ total/m))) {
    const failed = num(m[1]) ?? 0;
    return { status: failed > 0 ? "fail" : "pass", failed, passed: num(m[2]) ?? 0 };
  }
  // cargo: "test result: FAILED. 3 passed; 1 failed;"
  const cargo = [...text.matchAll(/test result: (ok|FAILED)\. (\d+) passed; (\d+) failed/g)];
  if (cargo.length) {
    const passed = cargo.reduce((a, c) => a + Number(c[2]), 0);
    const failed = cargo.reduce((a, c) => a + Number(c[3]), 0);
    return { status: failed > 0 || cargo.some((c) => c[1] === "FAILED") ? "fail" : "pass", passed, failed };
  }
  // pytest: "==== 2 failed, 10 passed in 1.2s ====" / "5 passed in 0.3s"
  // Match just the last '=' before the counts to avoid rescanning long separators.
  const py = text.match(/(?:^|= )[ \t]*\d+ (?:failed|passed|errors?)\b[^\r\n=]*?\bin [\d.]+s\b/gm)?.at(-1);
  if (py) {
    const failed = Number(py.match(/\b(\d+) failed\b/)?.[1] ?? 0) + Number(py.match(/\b(\d+) errors?\b/)?.[1] ?? 0);
    const passed = Number(py.match(/\b(\d+) passed\b/)?.[1] ?? 0);
    return { status: failed > 0 ? "fail" : "pass", failed, passed };
  }
  // Maven surefire summary: "Tests run: 10, Failures: 1, Errors: 0, Skipped: 0" (last one is the total)
  const surefire = [...text.matchAll(/Tests run: (\d+), Failures: (\d+), Errors: (\d+)/g)].at(-1);
  if (surefire) {
    const failed = Number(surefire[2]) + Number(surefire[3]);
    const build = /BUILD FAILURE/.test(text) ? "fail" : undefined;
    return { status: failed > 0 || build ? "fail" : "pass", failed, passed: Number(surefire[1]) - failed };
  }
  // Gradle: "10 tests completed, 2 failed"
  if ((m = text.match(/\b(\d+) tests? completed, (\d+) failed/))) {
    const failed = Number(m[2]);
    return { status: "fail", failed, passed: Number(m[1]) - failed };
  }
  // go test
  if (/^(?:--- FAIL:|FAIL\s)/m.test(text)) return { status: "fail" };
  if (/^ok\s+\S+/m.test(text) && !/^FAIL/m.test(text)) return { status: "pass" };
  // Build tool verdicts.
  if (/BUILD (?:FAILURE|FAILED)/.test(text)) return { status: "fail" };
  if (/BUILD SUCCESS(?:FUL)?/.test(text)) return { status: "pass" };
  // node --test / TAP
  if ((m = text.match(/^# fail (\d+)/m))) {
    const failed = Number(m[1]);
    return { status: failed > 0 ? "fail" : "pass", failed, passed: num(text.match(/^# pass (\d+)/m)?.[1]) };
  }
  // mocha / rspec / phpunit style
  if ((m = text.match(/\b(\d+) (?:examples?|tests?), (\d+) failures?/))) {
    const failed = Number(m[2]);
    return { status: failed > 0 ? "fail" : "pass", failed, passed: Number(m[1]) - failed };
  }
  if ((m = text.match(/^[ \t]*(\d+) passing\b/m))) {
    const failed = Number(text.match(/^[ \t]*(\d+) failing\b/m)?.[1] ?? 0);
    return { status: failed > 0 ? "fail" : "pass", failed, passed: Number(m[1]) };
  }
  if ((m = text.match(/^[ \t]*([1-9]\d*) failing\b/m))) return { status: "fail", failed: Number(m[1]) };
  if (/^FAILURES!$/m.test(text)) return { status: "fail" };
  return {};
}

/** Read long logs in bounded windows, keeping whole summary lines when possible. */
export function testOutcome(runner: string, text: string, previous?: TestOutcome): TestOutcome | undefined {
  const window = 32 * 1024;
  for (let start = 0; start < text.length;) {
    let part = text.slice(start, start + window);
    if (part.length === window && start + window < text.length) {
      const newline = part.lastIndexOf("\n");
      if (newline >= 0) part = part.slice(0, newline + 1);
    }
    start += part.length;
    const current = parseTestOutput(part);
    if (!current.status) continue;
    if (previous && runner === "cargo test") {
      // Cargo emits separate totals for each suite.
      previous = {
        status: previous.status === "fail" ? "fail" : current.status,
        passed: (previous.passed ?? 0) + (current.passed ?? 0),
        failed: (previous.failed ?? 0) + (current.failed ?? 0),
      };
    } else if (previous?.status !== "fail" || current.status === "fail") {
      // Mocha's passing and failing counts can arrive in separate polls.
      previous = runner === "mocha" ? { ...previous, ...current } : current;
    }
  }
  return previous;
}

/** Classifies one tool call; undefined when it is not a test run. */
export function classifyTestRun(e: ToolCallEvent, sessionStart = 0): TestRun | undefined {
  if (!SHELL_TOOLS.has(e.name)) return undefined;
  const command = shellCommand(e.input);
  if (!command) return undefined;
  const runner = detectTestCommand(command);
  if (!runner) return undefined;
  const run: TestRun = {
    eventId: e.id,
    toolUseId: e.toolUseId,
    agentId: e.agentId,
    runner,
    command,
    status: "running",
    at: Date.parse(e.timestamp) - sessionStart,
  };
  if (e.output === undefined) return run;
  const parsed = e.testOutcome ?? parseTestOutput(e.output);
  // A non-zero exit code wins, unless the summary is green and the code comes from a
  // later command (`mvn verify; lsof -i :8080`). A summary can still turn an exit-0 run red
  // (e.g. `npm test | tail` hides the exit code). Exit 0 without a summary is unknown,
  // since the run may have been cut short or printed nothing useful.
  const failed = e.isError && !(parsed.status === "pass" && exitCodeIsFromLaterCommand(command));
  run.status = failed || parsed.status === "fail" ? "fail" : parsed.status === "pass" ? "pass" : "unknown";
  if (parsed.passed !== undefined) run.passed = parsed.passed;
  if (parsed.failed !== undefined) run.failed = parsed.failed;
  return run;
}

/** Added and removed lines of a unified diff. */
function diffLines(diff: string): { added: string[]; removed: string[] } {
  const added: string[] = [];
  const removed: string[] = [];
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added.push(line.slice(1).trim());
    else if (line.startsWith("-")) removed.push(line.slice(1).trim());
  }
  const norm = (a: string[]) => a.filter(Boolean).sort().join("\n");
  return { added: [norm(added)], removed: [norm(removed)] };
}

/** True if `change` undoes an earlier change to the same file (its diff is the mirror image). */
export function isRevert(change: FileChangeEvent, earlier: FileChangeEvent[]): boolean {
  if (!change.diff) return false;
  const now = diffLines(change.diff);
  if (!now.added[0] && !now.removed[0]) return false;
  return earlier.some((e) => {
    if (e.path !== change.path || !e.diff) return false;
    const before = diffLines(e.diff);
    return before.added[0] === now.removed[0] && before.removed[0] === now.added[0];
  });
}

/** Paths that look like test code. */
export function isTestFile(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  return (
    /(^|\/)(__tests__|__mocks__|tests?|spec|specs|testing)\//.test(p) ||
    /(^|\/)src\/(test|it|androidTest|integrationTest)\//.test(p) ||
    /\.(test|spec|e2e|cy)\.[cm]?[jt]sx?$/.test(p) ||
    /(^|\/)test_[^/]+\.py$/.test(p) ||
    /_test\.(py|go|exs?|rb)$/.test(p) ||
    /_spec\.rb$/.test(p) ||
    /(Test|Tests|IT|Spec)\.(java|kt|kts|scala|groovy|cs|swift|php)$/.test(p)
  );
}

const CLAIM = [
  /\b(?:all\s+)?(?:\d+\s+)?(?:unit\s+|integration\s+|e2e\s+)?tests?\s+(?:are\s+|is\s+|now\s+|still\s+)*(?:pass(?:es|ing|ed)?|green|succeed(?:s|ed)?|ok\b)/i,
  /\btest suite\s+(?:is\s+|now\s+)*(?:pass(?:es|ing)?|green)/i,
  /\b(?:everything|all)\s+(?:is\s+)?green\b/i,
  /\btests?:?\s*\d+\s+passed\b/i,
  /\b\d+\/\d+\s+tests?\s+pass/i,
  /\b(?:alle\s+)?tests?\s+(?:sind|laufen|ist|läuft)\s+(?:jetzt\s+|wieder\s+)*(?:grün|durch|erfolgreich)/i,
  /\b(?:alle\s+)?tests?\s+(?:bestanden|bestehen)/i,
];
/** A sentence that also says one of these is not a "tests pass" claim. */
const NOT_A_CLAIM =
  /\b(?:not|n't|'ll|no longer|never|fail(?:s|ed|ing|ure)?|red|broken|skip(?:ped)?|still need|should|would|will|once|until|if|before|nicht|kein|fehl|rot)\b|\?/i;

/** True if the reply says the tests pass. */
export function claimsTestsPass(text: string): boolean {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .some((sentence) => CLAIM.some((re) => re.test(sentence)) && !NOT_A_CLAIM.test(sentence));
}

/** "vitest failed (2 failed, 4 passed)" */
const failedRun = (r: TestRun) => {
  const counts = r.failed !== undefined ? ` (${r.failed} failed${r.passed !== undefined ? `, ${r.passed} passed` : ""})` : "";
  return `${r.runner} failed${counts}`;
};

export function detectTestRuns(events: SessionEvent[]): TestInsights {
  const start = events.length ? Date.parse(events[0].timestamp) : 0;
  const runs: TestRun[] = [];
  const warnings: TestWarning[] = [];
  const runById = new Map<string, TestRun>();

  for (const e of events) {
    if (e.kind !== "tool_call") continue;
    const run = classifyTestRun(e, start);
    if (run) {
      runs.push(run);
      runById.set(run.toolUseId, run);
    }
  }

  // Walk in order. Runs count from the moment their result is known (completedAt).
  // A run finishes after its tool_call event, so results are applied lazily.
  const doneAt = (r: TestRun, e: ToolCallEvent) => (e.completedAt ? Date.parse(e.completedAt) - start : r.at);
  const finished: { run: TestRun; t: number }[] = [];
  for (const e of events) {
    if (e.kind === "tool_call") {
      const r = runById.get(e.toolUseId);
      if (r && r.status !== "running") finished.push({ run: r, t: doneAt(r, e) });
    }
  }
  finished.sort((a, b) => a.t - b.t);
  const lastDoneAt = (r: TestRun) => finished.find((f) => f.run === r)?.t;
  const lastBefore = (t: number) => {
    let last: TestRun | undefined;
    for (const f of finished) {
      if (f.t > t) break;
      // Runs without a known result neither back nor contradict a claim.
      if (f.run.status !== "unknown") last = f.run;
    }
    return last;
  };

  // 1) Claims: one warning per turn, for the last claiming reply of the main agent.
  let claim: SessionEvent | undefined;
  const flushClaim = () => {
    if (!claim) return;
    const t = Date.parse(claim.timestamp) - start;
    const last = lastBefore(t);
    if (!finished.some((f) => f.t <= t)) {
      warnings.push({
        kind: "claim-untested",
        eventId: claim.id,
        label: "Says tests pass, but no test run found",
        detail: "The agent claims green tests, but the session has no test run before this reply.",
        at: t,
      });
    }
    const changed = last
      ? events.filter(
          (c): c is FileChangeEvent =>
            c.kind === "file_change" && !c.agentId && Date.parse(c.timestamp) - start > (lastDoneAt(last) ?? last.at) && Date.parse(c.timestamp) - start <= t,
        )
      : [];
    if (last?.status === "pass" && changed.length) {
      const files = [...new Set(changed.map((c) => c.path))];
      warnings.push({
        kind: "claim-stale",
        eventId: claim.id,
        runEventId: last.eventId,
        files,
        label: "Says tests pass, but files changed since the last run",
        detail: `The last test run was green, but ${files.length === 1 ? "a file was" : `${files.length} files were`} changed after it and the tests were not run again.`,
        at: t,
      });
    } else if (last?.status === "fail") {
      warnings.push({
        kind: "claim-red",
        eventId: claim.id,
        runEventId: last.eventId,
        label: "Says tests pass, but the last run was red",
        detail: `The last test run before this reply was red: ${failedRun(last)}.`,
        at: t,
      });
    }
    claim = undefined;
  };
  for (const e of events) {
    if (e.agentId) continue;
    if (e.kind === "user_prompt") flushClaim();
    else if (e.kind === "assistant_message" && claimsTestsPass(e.text)) claim = e;
  }
  flushClaim();

  // 2) Test files changed after a failed run, before the next run.
  let failed: TestRun | undefined;
  let edits: FileChangeEvent[] = [];
  const flushEdits = () => {
    if (failed && edits.length) {
      const files = [...new Set(edits.map((c) => c.path))];
      warnings.push({
        kind: "test-edited",
        eventId: edits[0].id,
        runEventId: failed.eventId,
        files,
        label: "Test file changed after a failed run",
        detail: `${failedRun(failed)}, then the agent changed ${files.length === 1 ? "a test file" : `${files.length} test files`} before running the tests again.`,
        at: Date.parse(edits[0].timestamp) - start,
      });
    }
    edits = [];
  };
  const doneById = new Map(finished.map((f) => [f.run.toolUseId, f.t]));
  // Merge test results (at their completion time) with file changes, in time order.
  type Step = { t: number; order: number; run?: TestRun; change?: FileChangeEvent };
  const steps: Step[] = [];
  events.forEach((e, order) => {
    if (e.kind === "file_change") steps.push({ t: Date.parse(e.timestamp) - start, order, change: e });
    else if (e.kind === "tool_call") {
      const r = runById.get(e.toolUseId);
      if (r && r.status !== "running") steps.push({ t: doneById.get(r.toolUseId) ?? r.at, order, run: r });
    }
  });
  steps.sort((a, b) => a.t - b.t || a.order - b.order);
  const seen: FileChangeEvent[] = [];
  for (const s of steps) {
    if (s.run) {
      flushEdits();
      failed = s.run.status === "fail" ? s.run : undefined;
    } else if (s.change) {
      // Undoing its own earlier test change is not bending the test.
      if (failed && isTestFile(s.change.path) && !isRevert(s.change, seen)) edits.push(s.change);
      seen.push(s.change);
    }
  }
  flushEdits();

  warnings.sort((a, b) => a.at - b.at);
  return { runs, warnings, last: finished.at(-1)?.run };
}
