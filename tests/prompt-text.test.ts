import { describe, expect, it } from "vitest";
import { summarize } from "@/lib/claude/parser";
import { promptText } from "@/lib/prompt-text";
import type { SessionEvent } from "@/lib/schema";

describe("promptText", () => {
  it("shows what a person wrote inside a remote-session envelope", () => {
    const raw = '<wake reason="mention">\n  <project id="x">\n    <message from="human" id="1">Baue A &amp; B</message>\n  </project>\n</wake>';
    expect(promptText(raw)).toBe("Baue A & B");
  });
  it("prefers people over agents' notes in a relay, and falls back to the note", () => {
    const note = "  <note>\n      Go on.\n        - indented\n  </note>\n</relay>";
    expect(promptText(`<relay from="coordinator">\n  <cited id="1" author="coordinator">\n      Hi\n  </cited>\n  <cited id="2" author="user" name="A">\n      ok\n  </cited>\n${note}`)).toBe("ok");
    expect(promptText(`<relay from="coordinator">\n${note}`)).toBe("Go on.\n  - indented");
  });
  it("copes with a message that was cut off", () => {
    expect(promptText('<relay from="x">\n  <cited author="user">\n      half a sen')).toBe("half a sen");
  });
  it("shows slash and shell commands as typed", () => {
    expect(promptText("<command-message>a:b</command-message>\n<command-name>/a:b</command-name>\n<command-args>polish</command-args>")).toBe("/a:b polish");
    expect(promptText("<command-name>/ide</command-name>\n<command-args></command-args>")).toBe("/ide");
    expect(promptText("<bash-input> ls</bash-input>")).toBe("! ls");
  });
  it("keeps pasted markup", () => {
    const html = '<div class="a"><note>x</note></div>\nwhy is this broken?';
    expect(promptText(html)).toBe(html);
    expect(promptText("plain <b>text</b>")).toBe("plain <b>text</b>");
  });
});

describe("active time", () => {
  const ev = (min: number, kind: "user_prompt" | "assistant_message", i: number) =>
    ({ id: `e${i}`, sessionId: "s", source: "claude-code", kind, text: "x", timestamp: new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString() }) as SessionEvent;

  it("leaves out pauses when the agent reports no turn times", () => {
    const s = summarize("s", [ev(0, "user_prompt", 0), ev(1, "assistant_message", 1), ev(601, "user_prompt", 2), ev(602, "assistant_message", 3)], {});
    expect(s.durationMs).toBe(602 * 60_000);
    expect(s.activeDurationMs).toBe(2 * 60_000);
  });

  it("uses reported turn times that include silent thinking", () => {
    const turn = { id: "t", sessionId: "s", source: "claude-code", kind: "system", subtype: "turn_duration", durationMs: 9 * 60_000, timestamp: "2026-01-01T00:10:00.000Z" } as SessionEvent;
    const s = summarize("s", [ev(0, "user_prompt", 0), ev(9, "assistant_message", 1), turn], {});
    expect(s.activeDurationMs).toBe(9 * 60_000);
  });
});
