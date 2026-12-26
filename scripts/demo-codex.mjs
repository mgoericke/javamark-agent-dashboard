#!/usr/bin/env node
/** A synthetic Codex rollout for npm run demo. */
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = path.join(process.argv[2] ?? "demo-codex", "2026", "06", "18");
mkdirSync(dir, { recursive: true });
const id = "019ed99d-2f00-7c14-8f02-d09f134fa708";
const file = path.join(dir, `rollout-2026-06-18T10-00-00-${id}.jsonl`);
const rows = [];
function record(s, type, payload) {
  rows.push({ timestamp: new Date(Date.UTC(2026, 5, 18, 10, 0, s)).toISOString(), type, payload });
}
const item = (s, payload) => record(s, "response_item", payload);
function test(s, call_id, code, output) {
  item(s, { type: "function_call", call_id, name: "exec_command", arguments: JSON.stringify({ cmd: "pytest -q" }) });
  item(s + 3, { type: "function_call_output", call_id, output: `Process exited with code ${code}\nOutput:\n${output}` });
}

record(0, "session_meta", { id, cwd: "/work/inventory", git: { branch: "fix/empty-catalog" } });
record(1, "turn_context", { model: "gpt-5.4" });
item(1, { type: "message", role: "user", content: [{ type: "input_text", text: "Fix the crash when the catalog is empty" }] });
test(4, "before", 1, "FAILED test_catalog.py::test_empty - IndexError: list index out of range\n1 failed, 5 passed in 1.2s");
item(10, {
  type: "custom_tool_call", call_id: "fix", name: "apply_patch",
  input: "*** Begin Patch\n*** Update File: catalog.py\n@@\n def featured(products):\n-    return products[0]\n+    return products[0] if products else None\n*** End Patch",
});
item(11, { type: "custom_tool_call_output", call_id: "fix", output: "Exit code: 0\nOutput:\nSuccess. Updated the following files:\nM catalog.py" });
test(12, "after", 0, "6 passed in 1.1s");
item(18, { type: "message", role: "assistant", content: [{ type: "output_text", text: "An empty catalog now returns None. All six tests pass." }] });
record(18, "event_msg", { type: "token_count", info: { total_token_usage: {
  input_tokens: 5400, cached_input_tokens: 3200, output_tokens: 380, reasoning_output_tokens: 110,
} } });

writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const end = new Date(rows.at(-1).timestamp);
utimesSync(file, end, end);
console.log("Codex demo rollout:", file);
