import { describe, expect, it } from "vitest";
import { parseTranscript } from "@/lib/claude/parser";
import { buildFlowGraph } from "@/lib/graph";
import { detectLoops } from "@/lib/insights";
import { shellFileChanges } from "@/lib/shell-files";

const CWD = "/home/dev/shop";
const ch = (cmd: string, cwd = CWD) => shellFileChanges(cmd, cwd).map((c) => `${c.operation} ${c.path.replace(`${CWD}/`, "")}`);

describe("shellFileChanges", () => {
  it("reads redirects and tee", () => {
    expect(ch("echo a > a.txt; echo b >> 'b c.txt' 2>&1 && ls 2>/dev/null | tee -a out/d.txt")).toEqual(["write a.txt", "edit b c.txt", "edit out/d.txt"]);
    expect(ch("cat > src/A.java <<'EOF'\nclass A { int x = 1 > 0 ? 1 : 2; }\nrm b.txt\nEOF\necho done")).toEqual(["write src/A.java"]);
  });

  it("does not mistake quoted text, comments, heredocs or comparisons for commands", () => {
    expect(ch("git commit -F - <<'EOF'\na -> b\nrm x.ts\nEOF")).toEqual([]);
    expect(ch('echo "a > b.txt"; grep -n "rm x.ts" src/a.ts # > c.txt')).toEqual([]);
    expect(ch("[[ 3 > 2 ]] && (( a > b ))")).toEqual([]);
    expect(ch("awk '$1 > 5' data.csv")).toEqual([]);
    expect(ch("git commit -m 'mv a.ts b.ts'")).toEqual([]);
  });

  it("reads in-place edits (GNU and BSD sed, perl)", () => {
    expect(ch("sed -i '' -e 's/a/b/' -e 's/c/d/' src/a.ts README.md")).toEqual(["edit src/a.ts", "edit README.md"]);
    expect(ch("sed -i.bak 's/a/b/' src/a.ts; sed -E -i 's/x/y/' b.ts; perl -pi -e 's/a/b/' c.ts")).toEqual(["edit src/a.ts", "edit b.ts", "edit c.ts"]);
    expect(ch("sed 's/a/b/' src/a.ts; sed -n 1,5p b.ts")).toEqual([]);
  });

  it("reads mv, cp, rm, touch and their git variants", () => {
    expect(ch("mv src/a.ts src/b.ts")).toEqual(["delete src/a.ts", "create src/b.ts"]);
    expect(ch("git mv a.ts b.ts lib/")).toEqual(["delete a.ts", "create lib/a.ts", "delete b.ts", "create lib/b.ts"]);
    expect(ch("cp a.ts b.ts; rm -f c.ts; git rm d.ts; git rm --cached e.ts; touch f.ts")).toEqual(["create b.ts", "delete c.ts", "delete d.ts", "create f.ts"]);
  });

  it("follows cd, variables and simple for loops", () => {
    expect(ch("cd /home/dev/shop/api && F=src/x.ts; echo hi >> $F; cd .. ; touch \"${N:-y}.ts\" z.ts")).toEqual(["edit api/src/x.ts", "create z.ts"]);
    expect(ch("for s in main test; do mv src/$s/A.java src/$s/B.java; done; touch c.ts")).toEqual([
      "delete src/main/A.java", "create src/main/B.java", "delete src/test/A.java", "create src/test/B.java", "create c.ts",
    ]);
  });

  it("drops what it cannot resolve instead of guessing", () => {
    expect(ch("mv src/*.java lib/; echo x > $UNKNOWN; echo y > $(date).txt; cat list | xargs sed -i '' 's/a/b/'")).toEqual([]);
    expect(ch("cd $SOMEWHERE && touch a.ts")).toEqual([]);
  });

  it("ignores temp files, build output and logs", () => {
    expect(ch("echo a > /tmp/x.txt; echo b > /dev/null; touch target/a.txt node_modules/b.js; make > build.log")).toEqual([]);
  });

  it("keeps files of a neighbouring project and expands ~", () => {
    expect(ch("echo c > ../api/y.txt; touch ~/x/a.ts '~/b.ts'; R=~/r; touch $R/c.ts $HOME/d.ts")).toEqual([
      "write /home/dev/api/y.txt", "create /home/dev/x/a.ts", "create ~/b.ts", "create /home/dev/r/c.ts", "create /home/dev/d.ts",
    ]);
    expect(shellFileChanges("touch a.ts /tmp/b.ts", "/tmp/demo")).toEqual([{ path: "/tmp/demo/a.ts", operation: "create" }]);
    expect(shellFileChanges("touch ~/a.ts", "/srv/app")).toEqual([]);
  });

  it("reads Python and Node scripts, inline and written to a file first", () => {
    expect(ch(`python3 - <<'E'
import pathlib
p=pathlib.Path('pom.xml'); s=p.read_text()
p.write_text(s)
c = pathlib.Path("src/control")
(c/'Old.java').unlink()
(c / 'New.java').write_text('''package x; // open('no.txt','r')
''')
open('notes.md', 'a').write('x')
open('only-read.md').read()
E`)).toEqual(["write pom.xml", "delete src/control/Old.java", "write src/control/New.java", "edit notes.md"]);
    expect(ch(`S=/tmp/scratch; cat > $S/x.py <<'E'
from pathlib import Path
Path('src/a.py').write_text('')
E
python3 $S/x.py`)).toEqual(["write src/a.py"]);
    // A function parameter is not a known path.
    expect(ch("python3 - <<'E'\np=Path('a.py')\ndef f(root,name):\n    p=root/name; p.write_text('')\nE")).toEqual([]);
    expect(ch(`node -e "require('fs').writeFileSync('a.json', '{}')"`)).toEqual(["write a.json"]);
  });

  it("merges several changes of one file in a command", () => {
    expect(ch("touch a.ts; echo x >> a.ts; echo y > b.ts; rm b.ts")).toEqual(["create a.ts", "delete b.ts"]);
  });

  it("survives broken and huge input", () => {
    expect(ch("echo 'unclosed > a.txt")).toEqual([]);
    expect(ch("cat > a.txt <<EOF\nnever closed")).toEqual(["write a.txt"]);
    const t = performance.now();
    ch("echo x; ".repeat(40_000) + "for a in 1 2 3 4 5 6 7 8 9; do ".repeat(12) + "touch $a.ts; " + "done; ".repeat(12));
    expect(performance.now() - t).toBeLessThan(1500);
  });
});

describe("Claude Code transcript with file changes made by Bash", () => {
  const line = (o: object) => JSON.stringify({ sessionId: "s", cwd: CWD, isSidechain: false, ...o });
  const bash = (n: number, command: string, isError = false) => [
    line({ type: "assistant", uuid: `a${n}`, timestamp: `2026-01-01T10:0${n}:00.000Z`, message: { id: `m${n}`, role: "assistant", model: "m", content: [{ type: "tool_use", id: `t${n}`, name: "Bash", input: { command } }] } }),
    line({ type: "user", uuid: `u${n}`, timestamp: `2026-01-01T10:0${n}:02.000Z`, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `t${n}`, content: "", is_error: isError }] } }),
  ];
  const parse = (...lines: string[]) => parseTranscript(lines.join("\n")).events;

  it("creates file events and graph nodes, marked as made by the shell", () => {
    const events = parse(...bash(1, "cat > src/A.java <<'E'\nclass A {}\nE"), ...bash(2, "touch no.ts", true));
    const files = events.filter((e) => e.kind === "file_change");
    expect(files).toMatchObject([{ path: `${CWD}/src/A.java`, operation: "write", via: "shell", toolUseId: "t1", timestamp: "2026-01-01T10:01:02.000Z" }]);
    expect(buildFlowGraph(events).nodes.filter((n) => n.kind === "file").map((n) => n.changedAt !== undefined)).toEqual([true]);
  });

  it("still sees a loop when the repeated command itself writes a file", () => {
    const cmd = "npm run check > out.txt";
    expect(detectLoops(parse(...bash(1, cmd), ...bash(2, cmd), ...bash(3, cmd)))).toHaveLength(1);
    expect(detectLoops(parse(...bash(1, "npm run check"), ...bash(2, "touch a.ts"), ...bash(3, "npm run check")))).toHaveLength(0);
  });
});
