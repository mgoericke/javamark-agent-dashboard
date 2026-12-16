/**
 * Prompts as a person would read them. Remote sessions and slash commands wrap the
 * typed text in XML-like envelopes; only known envelopes are unwrapped, so HTML or XML
 * that somebody pasted into a prompt stays as it is.
 */
const ENVELOPE = /^\s*<(wake|relay|coordinator-relay|project_claude_message)\b/;
const COMMAND = /^\s*<command-(name|message|args)>/;
const BASH_INPUT = /^\s*<bash-input>([\s\S]*?)(?:<\/bash-input>|$)/;

const decode = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/** Drops the indentation that the envelope adds to every line. */
function dedent(s: string): string {
  const lines = s.replace(/^\s*\n/, "").trimEnd().split("\n");
  const indents = lines.filter((l) => l.trim()).map((l) => l.match(/^ */)![0].length);
  const n = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(n)).join("\n").trim();
}

/** Texts of all `<tag …>` elements whose attributes match; a cut-off text may lack the closing tag. */
function elements(text: string, tag: string, attrs?: RegExp): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)(?:</${tag}>|$)`, "g"))) {
    const body = decode(dedent(m[2]));
    if (body && (!attrs || attrs.test(m[1]))) out.push(body);
  }
  return out;
}

/** The readable part of a prompt; returns the text unchanged if it isn't wrapped. */
export function promptText(raw: string): string {
  if (COMMAND.test(raw)) {
    const part = (tag: string) => elements(raw, `command-${tag}`)[0];
    const name = part("name") ?? part("message");
    return name ? [name, part("args")].filter(Boolean).join(" ") : raw;
  }
  const bash = BASH_INPUT.exec(raw);
  if (bash) return `! ${decode(bash[1].trim())}`;
  if (!ENVELOPE.test(raw)) return raw;
  // What people wrote comes first, then notes from other agents, then whatever is inside.
  const people = [...elements(raw, "message", /\bfrom="human"/), ...elements(raw, "cited", /\bauthor="user"/)];
  if (people.length) return people.join("\n\n");
  const notes = elements(raw, "note");
  if (notes.length) return notes.join("\n\n");
  return decode(dedent(raw.replace(/<\/?[a-z_-]+\b[^>]*>/gi, ""))) || raw;
}
