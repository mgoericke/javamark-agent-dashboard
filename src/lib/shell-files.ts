/**
 * Files a shell command creates, changes or deletes, read from the command text.
 *
 * Agents log only the command and its output, so changes made with `mv`, `sed -i`,
 * redirects or an inline Python script would otherwise be invisible. This is a
 * heuristic: paths that depend on globs, command output or unknown variables are
 * left out rather than guessed, and there is never a diff.
 */
import type { FileOperation } from "./schema";

export interface ShellFileChange {
  path: string;
  operation: FileOperation;
}

export const SHELL_TOOLS = new Set(["Bash", "bash", "shell", "exec_command", "shell_command", "local_shell"]);

/** Codex logs a command string or an argv array, often wrapped in a shell. */
export function shellCommand(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return;
  const args = input as Record<string, unknown>;
  const command = args.command ?? args.cmd;
  if (typeof command === "string") return command;
  if (Array.isArray(command) && command.every((s) => typeof s === "string")) {
    const shell = /(?:^|[\\/])(?:sh|bash|dash|zsh|ksh|fish|pwsh|powershell)(?:\.exe)?$/i.test(command[0]);
    if (shell && /^-l?c$/.test(command[1])) return command[2];
    // A literal argv entry can contain spaces or operators such as ">".
    // Quote each word before feeding it to the shell heuristics.
    return command.map((arg) => /^[\w@%+=:,./-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'").join(" ");
  }
}

const MAX_COMMAND = 200_000;
/** Upper bound for evaluated commands, so nested loops cannot explode. */
const MAX_STEPS = 5_000;
/** Scratch files outside the project are not worth a node. */
const TEMP = /^\/(private\/)?(tmp|var)\/|^\/(dev|proc)\//;
const IGNORED = /(^|\/)(node_modules|target|build|dist|\.git|\.next)(\/|$)|\.log$/;

type Part = { text: string } | { variable: string } | { unknown: true };
type Word = { parts: Part[]; quoted: boolean; glob: boolean; /** Starts with an unquoted `~`. */ tilde?: boolean };
interface Command {
  words: Word[];
  redirects: { append: boolean; target: Word }[];
  heredoc?: string;
}

/* ---------- tokenizer ---------- */

/** Index after the bracket that closes the one before `i`. */
function skipBalanced(s: string, i: number, open: string, close: string): number {
  for (let depth = 1; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") i++;
    else if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) return s.length;
      i = end;
    } else if (c === open) depth++;
    else if (c === close && --depth === 0) return i + 1;
  }
  return s.length;
}

function parseCommands(s: string): Command[] {
  const out: Command[] = [];
  let cmd: Command = { words: [], redirects: [] };
  let word: Word | undefined;
  let redirect: { append: boolean } | undefined;
  let heredocs: { tag: string; strip: boolean; cmd: Command }[] = [];
  let i = 0;

  const w = () => (word ??= { parts: [], quoted: false, glob: false });
  const lit = (text: string) => {
    const last = w().parts.at(-1);
    if (last && "text" in last) last.text += text;
    else w().parts.push({ text });
  };
  const endWord = () => {
    if (!word) return;
    if (redirect) cmd.redirects.push({ ...redirect, target: word });
    else cmd.words.push(word);
    word = undefined;
    redirect = undefined;
  };
  const endCommand = () => {
    endWord();
    redirect = undefined;
    if (cmd.words.length || cmd.redirects.length) out.push(cmd);
    cmd = { words: [], redirects: [] };
  };
  /** Handles `$…` at position i (after the dollar sign). */
  const dollar = () => {
    const name = /^(?:\{(\w+)\}|([A-Za-z_]\w*))/.exec(s.slice(i, i + 120));
    if (name) {
      w().parts.push({ variable: name[1] ?? name[2] });
      i += name[0].length;
    } else if (s[i] === "(" || s[i] === "{") {
      i = skipBalanced(s, i + 1, s[i], s[i] === "(" ? ")" : "}");
      w().parts.push({ unknown: true });
    } else if (/[\d@*#?$!-]/.test(s[i] ?? "")) {
      i++;
      w().parts.push({ unknown: true });
    } else lit("$");
  };
  const backtick = () => {
    const end = s.indexOf("`", i);
    i = end < 0 ? s.length : end + 1;
    w().parts.push({ unknown: true });
  };

  while (i < s.length) {
    const c = s[i];
    if (c === "\\") {
      if (s[i + 1] !== "\n") lit(s[i + 1] ?? "");
      i += 2;
    } else if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) return out;
      lit(s.slice(i + 1, end));
      w().quoted = true;
      i = end + 1;
    } else if (c === '"') {
      w().quoted = true;
      lit("");
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === "\\") {
          const n = s[i + 1] ?? "";
          if (n !== "\n") lit('"\\$`'.includes(n) ? n : `\\${n}`);
          i += 2;
        } else if (s[i] === "$") {
          i++;
          dollar();
        } else if (s[i] === "`") {
          i++;
          backtick();
        } else lit(s[i++]);
      }
      if (i >= s.length) return out;
      i++;
    } else if (c === "$") {
      i++;
      dollar();
    } else if (c === "`") {
      i++;
      backtick();
    } else if (c === "#" && !word) {
      while (i < s.length && s[i] !== "\n") i++;
    } else if (c === "\n") {
      endCommand();
      i++;
      for (const h of heredocs) {
        const body: string[] = [];
        while (i < s.length) {
          const nl = s.indexOf("\n", i);
          const raw = s.slice(i, nl < 0 ? s.length : nl);
          i = nl < 0 ? s.length : nl + 1;
          const l = h.strip ? raw.replace(/^\t+/, "") : raw;
          if (l === h.tag) break;
          body.push(l);
        }
        h.cmd.heredoc = body.join("\n");
      }
      heredocs = [];
    } else if (/\s/.test(c)) {
      endWord();
      i++;
    } else if (c === "(" && s[i + 1] === "(" && !word) {
      i = skipBalanced(s, i + 1, "(", ")"); // (( arithmetic ))
    } else if (c === "<" || c === ">") {
      // A file descriptor right before the operator is not an argument.
      if (word && !word.quoted && word.parts.length === 1 && "text" in word.parts[0] && /^(\d+|&)$/.test(word.parts[0].text)) word = undefined;
      else endWord();
      const here = /^<<(-?)\s*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/.exec(s.slice(i, i + 200));
      if (here && s[i + 2] !== "<") {
        heredocs.push({ tag: here[2] ?? here[3] ?? here[4], strip: here[1] === "-", cmd });
        i += here[0].length;
      } else if (c === "<") {
        i += /^<+/.exec(s.slice(i, i + 3))![0].length;
        if (s[i] === "(") {
          i = skipBalanced(s, i + 1, "(", ")");
          w().parts.push({ unknown: true });
        }
      } else if (s[i + 1] === "&") {
        i += 2; // 2>&1
        while (/[\d-]/.test(s[i] ?? "")) i++;
      } else if (s[i + 1] === "(") {
        i = skipBalanced(s, i + 2, "(", ")");
      } else {
        const append = s[i + 1] === ">";
        i += append || s[i + 1] === "|" ? 2 : 1;
        redirect = { append };
      }
    } else if (c === "&" && s[i + 1] === ">") {
      endWord();
      i++; // &> file
    } else if (";&|()".includes(c)) {
      endCommand();
      i++;
    } else {
      if (c === "*" || c === "?" || (c === "[" && word) || c === "{") w().glob = true;
      if (c === "~" && !word) w().tilde = true;
      lit(c);
      i++;
    }
  }
  endCommand();
  return out;
}

/* ---------- paths ---------- */

function join(dir: string | undefined, p: string): string | undefined {
  const abs = p.startsWith("/");
  if (!abs && dir === undefined) return undefined;
  const segs: string[] = [];
  for (const seg of (abs ? p : `${dir}/${p}`).split("/")) {
    if (seg === "..") segs.pop();
    else if (seg && seg !== ".") segs.push(seg);
  }
  return `/${segs.join("/")}`;
}

const basename = (p: string) => p.replace(/\/+$/, "").split("/").at(-1) ?? p;
const hasExtension = (p: string) => /[^/]\.[^/.]+$/.test(p) || /(^|\/)\.[^/.]+$/.test(p);

/* ---------- inline scripts ---------- */

const STR = String.raw`(?:'([^'\n]*)'|"([^"\n]*)")`;
const PATH = String.raw`(?:pathlib\.)?Path\(\s*${STR}\s*\)`;
/** Same as PATH, without capture groups. */
const PATH_CALL = String.raw`(?:pathlib\.)?Path\(\s*(?:'[^'\n]*'|"[^"\n]*")\s*\)`;
const PY = new RegExp(
  [
    // 1: name, 2: right side of an assignment
    String.raw`(?:^|[;\n])[ \t]*(\w+)[ \t]*=(?!=)[ \t]*([^;\n]*)`,
    // 3: target expression, 4: method
    String.raw`(\([^()\n]*(?:\([^()\n]*\))?[^()\n]*\)|${PATH_CALL}|\b\w+)\.(write_text|write_bytes|unlink|touch)\(`,
    // 5: file expression, 6: mode
    String.raw`\bopen\(\s*([^,()\n]+?)\s*,\s*(?:mode\s*=\s*)?['"]([wax])[bt+]*['"]`,
  ].join("|"),
  "g",
);

/** Value of `'lit'`, `Path('lit')`, `name` or `name / 'lit'`, if known. */
function pyPath(expr: string, vars: Map<string, string>): string | undefined {
  let e = expr.trim();
  if (e.startsWith("(") && e.endsWith(")")) e = e.slice(1, -1).trim();
  const head = new RegExp(`^(?:${PATH}|${STR}|(\\w+))`).exec(e);
  if (!head) return undefined;
  let value = head[1] ?? head[2] ?? head[3] ?? head[4] ?? vars.get(head[5]);
  let rest = e.slice(head[0].length);
  while (value !== undefined && rest.trim()) {
    const next = new RegExp(`^\\s*/\\s*${STR}`).exec(rest);
    if (!next) return undefined;
    value = `${value}/${next[1] ?? next[2]}`;
    rest = rest.slice(next[0].length);
  }
  return value;
}

function scriptChanges(code: string, add: (path: string, op: FileOperation) => void) {
  const vars = new Map<string, string>();
  const scan = (text: string) => {
    for (const m of text.matchAll(PY)) {
      if (m[1] !== undefined) {
        const v = pyPath(m[2], vars);
        if (v === undefined) vars.delete(m[1]);
        else vars.set(m[1], v);
        // The right side may itself write: x = open('a', 'w')
        if (/\bopen\(|\.write_/.test(m[2])) scan(` ${m[2]}`);
      } else if (m[4] !== undefined) {
        const p = pyPath(m[3], vars);
        if (p) add(p, m[4] === "unlink" ? "delete" : m[4] === "touch" ? "create" : "write");
      } else if (m[6] !== undefined) {
        const p = pyPath(m[5], vars);
        if (p) add(p, m[6] === "a" ? "edit" : m[6] === "x" ? "create" : "write");
      }
    }
  };
  scan(code);
  for (const m of code.matchAll(/\b(writeFile|appendFile|unlink|rm)(?:Sync)?\(\s*(?:'([^'\n]+)'|"([^"\n]+)"|`([^`$\n]+)`)/g)) {
    add(m[2] ?? m[3] ?? m[4], m[1] === "writeFile" ? "write" : m[1] === "appendFile" ? "edit" : "delete");
  }
}

/* ---------- evaluation ---------- */

const PREFIX = new Set(["then", "do", "else", "elif", "if", "while", "until", "!", "{", "time", "sudo", "command", "exec", "env", "nohup"]);

/** Files changed by a shell command that starts in `cwd`; `root` is the project directory. */
export function shellFileChanges(command: string, cwd?: string, root = cwd): ShellFileChange[] {
  if (!cwd || !root || command.length > MAX_COMMAND) return [];
  const commands = parseCommands(command);
  const changes = new Map<string, FileOperation>();
  const vars = new Map<string, string | undefined>();
  /** Scripts written with `cat > x.py <<EOF`, to read when they are run. */
  const scripts = new Map<string, string>();
  const base = join("/", root)!;
  const home = /^(\/(?:Users|home)\/[^/]+|\/root)(\/|$)/.exec(base)?.[1];
  vars.set("HOME", home);
  let dir: string | undefined = cwd;
  let steps = 0;

  const value = (word: Word): string | undefined => {
    let s = "";
    for (const p of word.parts) {
      const v = "text" in p ? p.text : "variable" in p ? vars.get(p.variable) : undefined;
      if (v === undefined) return undefined;
      s += v;
    }
    if (word.tilde && /^~(\/|$)/.test(s)) return home && home + s.slice(1);
    return s;
  };
  const file = (word: Word | undefined) => (word && !word.glob ? value(word) : undefined);
  const add = (p: string | undefined, op: FileOperation) => {
    const path = p && !p.endsWith("/") ? join(dir, p) : undefined;
    if (!path) return;
    const inside = path.startsWith(`${base}/`);
    if ((!inside && TEMP.test(path)) || IGNORED.test(inside ? path.slice(base.length) : path)) return;
    const before = changes.get(path);
    if (before === "create" && op !== "delete") return;
    changes.set(path, before === "delete" && op !== "delete" ? "write" : op);
  };

  const run = (c: Command) => {
    let words = c.words;
    while (words.length) {
      const first = words[0].quoted ? undefined : value(words[0]);
      const head = words[0].parts[0];
      const text = head && "text" in head ? head.text : "";
      const assign = /^([A-Za-z_]\w*)=/.exec(text);
      if (assign) {
        const rest: Word = { ...words[0], tilde: text[assign[0].length] === "~", parts: [{ text: text.slice(assign[0].length) }, ...words[0].parts.slice(1)] };
        vars.set(assign[1], rest.glob ? undefined : value(rest));
      } else if (!first || !PREFIX.has(first)) break;
      words = words.slice(1);
    }
    let name = words.length ? basename(value(words[0]) ?? "") : "";
    if (name === "[[" || name === "[") return;

    for (const r of c.redirects) {
      const target = file(r.target);
      const path = target && join(dir, target);
      if (path && c.heredoc !== undefined && !r.append) scripts.set(path, c.heredoc);
      add(target, r.append ? "edit" : "write");
    }
    if (!name) return;
    let args = words.slice(1);
    if (name === "git") {
      name = value(args[0] ?? { parts: [], quoted: false, glob: false }) ?? "";
      if (name !== "mv" && name !== "rm") return;
      args = args.slice(1);
      if (args.some((a) => value(a) === "--cached")) return;
    }
    const isOption = (a: Word) => /^-./.test(value(a) ?? "");
    const operands = args.filter((a) => !isOption(a));

    switch (name) {
      case "cd":
        dir = operands.length === 1 && file(operands[0]) !== undefined ? join(dir, file(operands[0])!) : undefined;
        return;
      case "export":
      case "local":
        for (const a of args) run({ words: [a], redirects: [] });
        return;
      case "tee":
        for (const a of operands) add(file(a), args.some((x) => value(x) === "-a") ? "edit" : "write");
        return;
      case "touch":
        for (const a of operands) add(file(a), "create");
        return;
      case "rm":
      case "unlink":
        // Without an extension it is most likely a directory.
        for (const a of operands) if (hasExtension(file(a) ?? "")) add(file(a), "delete");
        return;
      case "mv":
      case "cp": {
        const dest = file(operands.at(-1));
        const sources = operands.slice(0, -1);
        if (!dest) return;
        for (const s of sources) {
          const from = file(s);
          if (!from || !hasExtension(from)) continue;
          const intoDir = sources.length > 1 || /(^|\/)\.{0,2}$/.test(dest) || !hasExtension(dest);
          if (name === "mv") add(from, "delete");
          add(intoDir ? `${dest.replace(/\/+$/, "") || "/"}/${basename(from)}` : dest, "create");
        }
        return;
      }
      case "sed":
      case "gsed":
      case "perl": {
        const inPlace = args.findIndex((a) => (name === "perl" ? /^-[a-zA-Z0-9]*i/ : /^(-[EnrsuzE]*i|--in-place)/).test(value(a) ?? ""));
        if (inPlace < 0) return;
        const files: Word[] = [];
        let script = false;
        for (let i = 0; i < args.length; i++) {
          const v = value(args[i]);
          if (v === "" && i === inPlace + 1) continue; // BSD: sed -i ''
          if (v !== undefined && /^(-[a-zA-Z0-9]*[ef]|--expression|--file)$/.test(v)) {
            script = true;
            i++;
          } else if (!isOption(args[i])) files.push(args[i]);
        }
        for (const f of script ? files : files.slice(1)) add(file(f), "edit");
        return;
      }
      default:
        if (!/^(python[\d.]*|node|bun|deno|tsx)$/.test(name)) return;
    }

    const flag = args.findIndex((a) => /^(-c|-e|--eval)$/.test(value(a) ?? ""));
    const path = join(dir, file(operands[0]) ?? "");
    // Inline code in double quotes may contain variables; literal parts are enough here.
    const code =
      flag >= 0
        ? args[flag + 1]?.parts.map((p) => ("text" in p ? p.text : "$")).join("")
        : (operands[0] && value(operands[0]) !== "-" && path ? scripts.get(path) : c.heredoc);
    if (code) scriptChanges(code, add);
  };

  const keyword = (c: Command) => (c.words[0] && !c.words[0].quoted ? value(c.words[0]) : undefined);
  const block = (from: number, to: number) => {
    for (let i = from; i < to && steps < MAX_STEPS; i++) {
      const c = commands[i];
      // `do for x in …` on one line: the loop starts after the keyword.
      const words = c.words.slice(c.words.findIndex((x) => x.quoted || !PREFIX.has(value(x) ?? "")));
      if (words.length >= 3 && value(words[0]) === "for" && value(words[2]) === "in") {
        let depth = 1;
        let end = i + 1;
        for (; end < to; end++) {
          const k = keyword(commands[end]);
          if (k === "done" && --depth === 0) break;
          if (commands[end].words.some((x, n) => n < 2 && !x.quoted && /^(for|while|until)$/.test(value(x) ?? ""))) depth++;
        }
        const name = value(words[1])!;
        for (const item of words.slice(3)) {
          if (steps >= MAX_STEPS) break;
          vars.set(name, item.glob ? undefined : value(item));
          block(i + 1, end);
        }
        i = end;
      } else {
        steps++;
        run(c);
      }
    }
  };
  block(0, commands.length);
  return [...changes].map(([path, operation]) => ({ path, operation }));
}
