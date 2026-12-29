import { afterEach, describe, expect, it } from "vitest";
import { MASK, maskEvent, maskSecrets, maskSession, maskStream, maskText } from "@/lib/secrets";
import { emptyUsage, type ParsedSession, type SessionEvent } from "@/lib/schema";

// Fake tokens are assembled at runtime so this file doesn't look like it holds real ones.
const rnd = (n: number, chars = "aB3dE5fG7hJ9kLmN2pQ4rS6tU8vW0xYz") =>
  Array.from({ length: n }, (_, i) => chars[(i * 7 + 3) % chars.length]).join("");
const fake = {
  anthropic: "sk-" + "ant-api03-" + rnd(40),
  openai: "sk-" + "proj-" + rnd(40),
  github: "gh" + "p_" + rnd(36),
  githubPat: "github" + "_pat_" + rnd(40),
  aws: "AK" + "IA" + rnd(16, "ABCDEFGHJKLMNPQRSTUVWXYZ234567"),
  google: "AI" + "za" + rnd(35),
  slack: "xo" + "xb-" + rnd(24, "0123456789"),
  stripe: "sk" + "_live_" + rnd(24),
  jwt: "ey" + "J" + rnd(20) + ".ey" + "J" + rnd(30) + "." + rnd(30),
};

const masked = (s: string) => maskSecrets(s).text;

describe("maskSecrets: token formats", () => {
  for (const [name, token] of Object.entries(fake)) {
    it(`masks ${name} tokens`, () => {
      const r = maskSecrets(`value is ${token} here`);
      expect(r.text).not.toContain(token);
      expect(r.text).toContain(MASK);
      expect(r.text).toMatch(/^value is \S+ here$/);
      expect(r.count).toBe(1);
    });
  }

  it("keeps the non-secret prefix so you can tell what kind of key it was", () => {
    expect(masked(fake.github)).toBe(`ghp_${MASK}`);
    expect(masked(fake.anthropic)).toBe(`sk-ant-${MASK}`);
  });

  it("masks private key blocks, also when cut off by a text limit", () => {
    const body = rnd(64) + "\n" + rnd(64);
    const block = `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----`;
    const out = masked(`key:\n${block}\ndone`);
    expect(out).not.toContain(body.slice(0, 20));
    expect(out).toContain("done");
    expect(masked(`-----BEGIN RSA PRIVATE KEY-----\n${body}`)).toBe(`-----BEGIN RSA PRIVATE KEY-----${MASK}`);
  });

  it("masks bearer tokens and passwords in URLs", () => {
    const t = rnd(32);
    expect(masked(`curl -H "Authorization: Bearer ${t}"`)).toBe(`curl -H "Authorization: Bearer ${MASK}"`);
    expect(masked("postgres://app:s3cretPass@db:5432/x")).toBe(`postgres://app:${MASK}@db:5432/x`);
  });
});

describe("maskSecrets: secret-named keys", () => {
  it("masks every value in .env lines", () => {
    const env = ["DB_PASSWORD=postgres", "export GITHUB_TOKEN=abc123def456", "API_KEY='quoted-value'", "PORT=3000", "DEBUG=true"].join("\n");
    expect(masked(env)).toBe(
      [`DB_PASSWORD=${MASK}`, `export GITHUB_TOKEN=${MASK}`, `API_KEY='${MASK}'`, "PORT=3000", "DEBUG=true"].join("\n"),
    );
  });

  it("masks .env lines inside JSON-escaped text", () => {
    expect(masked(String.raw`"content":"A=1\nSECRET_KEY=hunter22\nB=2"`)).toBe(String.raw`"content":"A=1\nSECRET_KEY=${MASK}\nB=2"`);
  });

  it("masks quoted values in JSON, YAML and code", () => {
    expect(masked(`{"apiKey": "abcd1234efgh"}`)).toBe(`{"apiKey": "${MASK}"}`);
    expect(masked(`client_secret: 'abcd1234efgh'`)).toBe(`client_secret: '${MASK}'`);
    expect(masked(`const password = "hunter22";`)).toBe(`const password = "${MASK}";`);
  });

  it("masks bare values that look like secrets", () => {
    expect(masked("password: Xy7!kd93kd")).toBe(`password: ${MASK}`);
    expect(masked("--token=0a1b2c3d4e5f6a7b")).toBe(`--token=${MASK}`);
  });

  it("leaves code, types and placeholders alone", () => {
    const code = [
      "const token = getToken();",
      "password: string;",
      "apiKey: process.env.API_KEY,",
      "maxTokens: 4096",
      "GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }}",
      "OPENAI_API_KEY=$OPENAI_API_KEY",
      "API_KEY=your-api-key",
      "tokens: 1234",
      "PWD=/Users/me/project",
      "Bearer authentication is used",
    ].join("\n");
    expect(maskSecrets(code)).toEqual({ text: code, count: 0 });
  });

  it("does not mask an already masked value again", () => {
    const once = masked(`API_KEY=${rnd(20)} and ${fake.github}`);
    expect(maskSecrets(once)).toEqual({ text: once, count: 0 });
  });
});

const ev = (e: Partial<SessionEvent> & Pick<SessionEvent, "kind">): SessionEvent =>
  ({ id: "e1", sessionId: "s", timestamp: "2026-01-01T00:00:00Z", source: "claude-code", ...e }) as SessionEvent;

describe("masking events and sessions", () => {
  afterEach(() => {
    delete process.env.AGENT_DASHBOARD_MASK_SECRETS;
  });

  it("masks tool output, nested tool input and diffs", () => {
    const call = ev({
      kind: "tool_call",
      toolUseId: "t",
      name: "Bash",
      input: { command: `curl -H "Authorization: Bearer ${rnd(30)}" x`, env: { OPENAI_API_KEY: fake.openai }, n: 1 },
      output: `GITHUB_TOKEN=${fake.github}`,
    } as Partial<SessionEvent> & { kind: "tool_call" });
    const { event, count } = maskEvent(call);
    expect(JSON.stringify(event)).not.toContain(fake.github);
    expect(JSON.stringify(event)).not.toContain(fake.openai);
    expect(count).toBe(3);
    expect((event as { input: { n: number } }).input.n).toBe(1);

    const diff = ev({ kind: "file_change", toolUseId: "t", path: ".env", operation: "edit", diff: "-API_KEY=old123456\n+API_KEY=new654321" } as Partial<SessionEvent> & { kind: "file_change" });
    expect((maskEvent(diff).event as { diff: string }).diff).toBe(`-API_KEY=${MASK}\n+API_KEY=${MASK}`);
  });

  it("returns the same object when there is nothing to mask", () => {
    const e = ev({ kind: "assistant_message", text: "all good" } as Partial<SessionEvent> & { kind: "assistant_message" });
    expect(maskEvent(e)).toEqual({ event: e, count: 0 });
  });

  const session = (): ParsedSession => ({
    summary: {
      id: "s",
      source: "claude-code",
      title: `use ${fake.anthropic} please`,
      models: [],
      tokens: emptyUsage(),
      tokensByModel: {},
      toolUsage: {},
      toolCallCount: 0,
      userPromptCount: 1,
      assistantMessageCount: 0,
      subagentCount: 0,
      filesChanged: [],
    },
    events: [ev({ kind: "user_prompt", text: `use ${fake.anthropic} please` } as Partial<SessionEvent> & { kind: "user_prompt" })],
  });

  it("masks a session and counts the masked values", () => {
    const s = maskSession(session());
    expect(s.summary.title).toBe(`use sk-ant-${MASK} please`);
    expect(s.summary.maskedSecrets).toBe(1);
    expect(JSON.stringify(s)).not.toContain(fake.anthropic);
  });

  it("can be turned off", () => {
    process.env.AGENT_DASHBOARD_MASK_SECRETS = "0";
    const raw = session();
    expect(maskSession(raw)).toBe(raw);
    expect(maskText(fake.github)).toBe(fake.github);
  });

  it.each([1, 90000])("masks a token split between raw chunks after %i characters", async (length) => {
    const line = JSON.stringify({ content: `${"a".repeat(length)} ${fake.github} b\nAPI_KEY=abc123def456\n` });
    const bytes = new TextEncoder().encode(line);
    const split = line.indexOf(fake.github) + 10;
    const input = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, split));
        c.enqueue(bytes.slice(split));
        c.close();
      },
    });
    const out = await new Response(maskStream(input)).text();
    expect(out).not.toContain(fake.github);
    expect(out).not.toContain("abc123def456");
    expect(JSON.parse(out).content).toContain(MASK);
  });
});
