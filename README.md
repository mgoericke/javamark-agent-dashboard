# javamark agent dashboard

[![Release](https://img.shields.io/github/v/release/mgoericke/javamark-agent-dashboard?label=release)](https://github.com/mgoericke/javamark-agent-dashboard/releases)
[![License: MIT](https://img.shields.io/github/license/mgoericke/javamark-agent-dashboard)](LICENSE)
[![Node.js >= 22.13](https://img.shields.io/badge/node-%3E%3D22.13-brightgreen)](https://nodejs.org)
[![Works with Claude Code, Codex and OpenCode](https://img.shields.io/badge/works%20with-Claude%20Code%20%C2%B7%20Codex%20%C2%B7%20OpenCode-7c3aed)](#quickstart)

**Ever wondered what your coding agent is actually doing?** This is a local dashboard
for [Claude Code](https://code.claude.com), [Codex](https://developers.openai.com/codex/) and [OpenCode](https://opencode.ai) sessions: pick a session, see its tokens,
tool calls, failures and changed files, and replay the whole run as an animated flow
graph (Prompt → Agent → Tools / Subagents → Files). Live sessions update while the
agent works.

It also manages your local [Docker Sandboxes](#manage-docker-sandboxes-experimental): create one step by
step, start and stop it, and control its secrets and network access.

![Dashboard: navigation, session list and Agent Flow with tests node, dashed read edges and Agent Health badges](docs/screenshots/01-hero.png)

<details>
<summary><b>Agent Replay in action</b> (animated)</summary>

![Agent Replay: the flow graph builds up step by step as the session is replayed](docs/screenshots/05-replay.gif)

</details>

The dashboard listens on `127.0.0.1` only. It reads local Claude Code and Codex
transcripts and OpenCode's session database. Session data stays on your machine.

## Quickstart

You need Node.js 22.13 or newer.

**1. Start the dashboard** (first run builds the app, takes about 30 s):

```bash
npx javamark-agent-dashboard
```

From a local checkout, run `npm ci` and `npm start` instead.

It opens <http://127.0.0.1:3737>. Your existing Claude Code sessions show up
right away: the dashboard reads **every session of every project** in
`~/.claude/projects` (subagent transcripts included). Point it somewhere else with
`--projects <dir>` or `CLAUDE_PROJECTS_DIR`.

**Codex** sessions appear automatically from `~/.codex/sessions` (or
`$CODEX_HOME/sessions`). The dashboard reads `rollout-*.jsonl` files in the sessions
folder and its dated subfolders every 1.5 s. No plugin or API key is needed.
Use `--codex-dir <dir>` or `CODEX_SESSIONS_DIR` to point directly at a sessions
folder, or `--no-codex` to disable discovery. Only locally saved rollouts are
available. Ephemeral runs and cloud sessions without a local rollout won't appear.

Starting the same build again on the same port reuses the running dashboard's
settings unless you pass `--sandbox` or `--auto-sandboxes`. Restart it or
choose another port for options such as `--no-codex` or a different sessions
directory to take effect.

OpenCode sessions show up next to them, read-only from OpenCode's SQLite database
(`~/.local/share/opencode/opencode*.db`, OpenCode 1.x and 2.x). Subagent sessions
appear as branches of the session that started them. Nothing to install: changes
are picked up every 1.5 s while OpenCode works. Point it somewhere else with
`--opencode-dir <dir>` or `OPENCODE_DATA_DIR`, or turn it off with `--no-opencode`.
When multiple agents show up, each session in the sidebar is labeled with its agent.

**2. Optional: Agent Live via the Claude Code plugin.** Without the plugin the
dashboard still picks up transcript changes (every 1.5 s). With it, tool calls appear
the moment they start. In Claude Code:

```
/plugin marketplace add mgoericke/javamark-agent-dashboard
/plugin install javamark-agent-dashboard@javamark-agent-dashboard
```

The plugin registers hooks that forward each event to the dashboard. It never edits
your `settings.json`, never blocks the agent (1.5 s timeout, always exits 0) and
does nothing when the dashboard isn't running.

**Diffs for shell commands.** Claude Code keeps no diff when the agent changes files
through Bash (`sed -i`, `mv`, `>>`, `python … write_text`). Around each Bash call the
plugin therefore asks git: before the command it notes `git status` of the repository
that contains the session's folder (plus a hash and a temporary copy of files that are
already uncommitted), afterwards it compares again and sends a diff for every file the
command created, changed or deleted. These files show up *via shell* with `+/−` counts
and a colored diff in the Agent Timeline and the Agent Inspector.

- Only files git can see: ignored files and files outside the repository keep the
  heuristic (no diff). Outside a git repository nothing happens.
- Fast and bounded: one `git status` before and after (about 50–100 ms in a normal
  repository), each git call stops after 1.5 s, at most 50 files and 2.5 s of diffs per
  command, at most 2,000 uncommitted files (larger trees are skipped), and each diff
  is capped at 32 KB (`AGENT_DASHBOARD_SHELL_DIFF_KB`).
- It only runs while the dashboard is reachable, the snapshot lives in your temp
  folder (`javamark-agent-dashboard-shell`) and is deleted after the call, and the
  diff goes to the same loopback address as every other event.
- Two Bash calls running at the same time may both list a file one of them changed.
- Turn it off with `AGENT_DASHBOARD_SHELL_DIFFS=0` in the environment Claude Code runs in.

You only need the plugin for live events. Without it you still see all sessions;
running ones just update with a short delay (transcript polling). Choose where the
hooks fire with the install scope:

| Scope | Command | Hooks fire in | Stored in |
| --- | --- | --- | --- |
| `user` (default) | `/plugin install javamark-agent-dashboard@javamark-agent-dashboard` | every project, only for you | your user settings |
| `project` | `claude plugin install javamark-agent-dashboard@javamark-agent-dashboard --scope project` | this repository, for everyone who uses it | `.claude/settings.json` (committed) |
| `local` | `claude plugin install javamark-agent-dashboard@javamark-agent-dashboard --scope local` | this repository, only for you | `.claude/settings.local.json` (not committed) |

The scope only decides which sessions send live events. It does **not** filter
what the dashboard shows: that always starts from all sessions in the transcript
folder. To look at one project, use the **project filter**:

- **In the sidebar:** the *Project* picker at the top lists every project (named
  after its folder, with the number of sessions) and is searchable. The choice is
  part of the URL (`?project=…`, shareable and bookmarkable) and remembered per browser.
  *All projects* removes the filter.
- **At start:** `--project <path|name>` opens the dashboard filtered to one project.
  `--project .` means the folder you start it in (subfolders included), a bare name
  such as `--project todo-api` matches every project folder with that name.

```bash
cd ~/work/todo-api && npx javamark-agent-dashboard --project .
```

## Updating

Run the same command again:

```bash
npx javamark-agent-dashboard
```

npx checks npm for a newer version each time (right after a release it can take a few
minutes to show up). The CLI builds a new version once (about 30 s); old builds in
`~/.javamark-agent-dashboard/app/` are removed. If an older dashboard is still
running on the port, the CLI says so and stops: quit the old one first (Ctrl+C in its
terminal). The version and build are printed at startup. The version is also in the
footer; hover over it for the build. `--rebuild` forces a fresh build of the current copy.

### Pin a version

Every version bump on `main` gets a tag and a
[GitHub release](https://github.com/mgoericke/javamark-agent-dashboard/releases)
with notes, and the same version goes to npm. To run a fixed version, name it:

```bash
npx javamark-agent-dashboard@0.13.1
```

Versions before 0.13.1 are not on npm. Run those, or the latest commit on `main`,
straight from GitHub:

```bash
npx github:mgoericke/javamark-agent-dashboard#v0.9.0
npx github:mgoericke/javamark-agent-dashboard
```

The Claude Code plugin carries the same version as the dashboard. To release, bump
the version with `npm version <x.y.z> --no-git-tag-version` (it also updates
`plugin/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`) or run
`node scripts/sync-plugin-version.mjs` after editing `package.json`. A test and the
*Check* workflow on pull requests fail when the versions differ. How the npm part of a
release works: [docs/releasing.md](docs/releasing.md).

## The dashboard is built from named pieces

- **Agent Flow:** an animated graph of the session: prompts, agent turns, tools grouped
  per turn (with call counts and failures), subagents as their own branches, and the
  files they touched: a solid arrow when a tool changed a file, a dashed arrow to a
  quieter, dashed file node when it only read it (`Read`, or `Grep` on a single file).
  Edits and reads through an IDE's MCP server count too (JetBrains IDEs such as
  IntelliJ IDEA: `replace_text_in_file`, `create_new_file`, `apply_patch`, `read_file`, …).
  Files changed by shell commands (`mv`, `cp`, `rm`, `sed -i`, redirects, inline Python or
  Node scripts) are marked *via shell*. Without the plugin they are read from the
  command: a heuristic without a diff, and paths with globs or unknown variables are
  left out. With the plugin they come with a real diff (see *Diffs for shell commands* below).
  Tools that ran the same call in circles get an orange
  **↻ possible loop** marker. Test runs get their own **Tests** node with a green or
  red marker for the last run (it changes as the replay moves on).
- **Agent Replay:** play the session back at 1–8×, pause, scrub or step turn by turn
  while the camera follows the activity.
- **Agent Inspector:** click (or focus and press Enter) any node to see what was
  processed there: prompt, replies and thinking, every tool call with input and
  output, colored diffs, a subagent's task and result.
- **Agent Ledger:** a one-sentence summary plus tiles for prompts, tool calls, failed
  calls, fresh vs. cached tokens and duration, tool usage and changed files.
- **Agent Timeline:** every event in order, grouped by turn, filterable (prompts,
  replies, tool calls, file changes, failures, possible loops, idle, test runs), with a jump
  back into the graph. Pauses of 2 minutes or more show up as idle rows.
  Replies are shown as formatted Markdown; prompts without their technical envelope
  (**Original message** has the raw text).
- **Active time:** pauses of two minutes or more don't count, so a session left open
  overnight shows the time the agent worked. The total is next to it. Forked Codex
  sessions measure both times from their own start, while retaining copied history
  in replay.
- **Agent Health:** spots where a session got stuck, for Claude Code, Codex and OpenCode:
  - *Possible loops:* the same tool with the same input (key order ignored) three
    times, or twice in a row, with no file change in between. A file change resets
    the count, so "edit, run tests, edit, run tests" is not a loop. Subagents are
    checked separately.
  - *Idle:* pauses of 2 minutes or more, labeled "waiting for the user" (the next
    event is your prompt) or "no activity from the agent", plus tool calls that ran
    that long (time spent in a tool is not counted as idle).
  - *How it ended:* Completed (the agent replied last), Interrupted (Esc in Claude
    Code, aborted in Codex or OpenCode), Ended with an error (API error or a failed last
    tool call), Cut off (the log stops mid-work), Unanswered, or Running for live
    sessions. Shown next to the session title, in the Agent Ledger and at the end of
    the timeline.
  - *Test runs (red/green):* shell calls that run tests (`npm test`, `npm run e2e`, `test:*` scripts, `vitest`, `jest`,
    `pytest`, `mvn test`, `gradle test`, `go test`, `cargo test`, `dotnet test`,
    `rspec`, `phpunit`, `make test` and more) show up as **Test** events. Green or red
    comes from the exit code, and from the runner's summary when the exit code is
    hidden (`npm test | tail`); pass/fail counts are shown when the runner prints them.
    A run that exits with 0 but prints no summary the dashboard recognizes is shown
    as **no result** (gray), not green.
    Two warnings build on them:
    - *Says tests pass, but the last run was red* (or there was no test run at all,
      or files changed after the last green run): the agent's reply claims green
      tests and the last test run before it does not back that up.
    - *Test file changed after a failed run:* a test run failed and the agent then
      edited a test file before running the tests again. Sometimes that is the right
      fix, sometimes it is the agent bending the test, so take a look. Undoing its
      own earlier test change (a revert) does not count.

    Warnings appear next to the session title, in the Agent Ledger and as red rows
    in the timeline, with a link to the test run they refer to.

  These are heuristics on the logs, so treat them as a hint where to look.

  ![Agent Health with test runs: red and green runs, a test edited after a failure and "tests pass" claims that the runs don't back up](docs/screenshots/08-agent-health.png)
- **Agent Live:** the Claude Code plugin streams hook events, so running sessions
  update while the agent works (transcript polling works without it, just slower).
  The dashboard checks Codex rollouts and the OpenCode database every 1.5 s.
- **Agent Pulse** *(experimental)*: a calm, full-screen view of what your agents are
  doing right now, made for a second screen. It pays off when several agents run in
  parallel: one glance shows which one is busy, waiting, red or going in circles. For a
  single session, Agent Flow tells you more. Open it with **✦ Agent Pulse** in the sidebar (or
  **✦ Open in Agent Pulse** on a session) or go to `http://127.0.0.1:3737/pulse`.
  Every live session is a glowing core that breathes faster while the agent is busy
  and dims while it waits or after it ended. The files it works on orbit the core
  (green: changed, gray: only read); an edit flies out to its file, a read streams back
  in. Tests sit below the core and end in a green or red wave; the ring around the core
  shows the last test runs. An orange dashed ring marks Agent Health warnings (possible
  loop, a "tests pass" claim the runs don't back). A small card per session shows what
  the agent is running, tokens and calls per minute, files, errors and the health
  chips; a ticker at the bottom lists the latest events. Up to six live sessions sit
  side by side and appear on their own; with nothing live it shows the most recent
  session. `F` fullscreen, `H` hides the cards, `Space` pauses the motion. It keeps the
  screen awake while a session is live and stays still if your system prefers reduced
  motion. `?s=<session id>` pins one session, `?project=` filters like the dashboard.

  ![Agent Pulse: two live sessions as glowing cores with their files in orbit, test results and a possible-loop ring](docs/screenshots/09-agent-pulse.gif)

  Inside the dashboard, `W` (or the **✦ Pulse** button in Agent Flow) still adds the
  particles along the edges and the pulsing active nodes while a replay runs or in
  fullscreen.

Long sessions open at their newest turns, at a size you can read, and keep up as new
turns arrive. **Whole session** above the graph shows everything at once. Once
you move or zoom the graph yourself, it stays where you put it.

On wide screens (about 1920 px and up) Agent Flow and Agent Timeline sit side by side;
drag the divider (or focus it and use ←/→, double-click to reset) to share the
space, and drag the Agent Inspector's left edge to make it wider. Both widths are
remembered per browser.

![Agent Flow and Agent Timeline side by side on a 2560 px screen](docs/screenshots/07-wide-layout.png)

The sessions sidebar lists every session with project, date, tokens, tool calls,
duration, failed calls and a LIVE badge; `J` / `K` switch sessions.

## Navigation and settings

The bar on the left switches between the areas. **☰** shows or hides the labels.

- **Sessions:** everything described above. Your session and its filters stay as they are while you look at
  another area.
- **Sandboxes:** manage Docker Sandboxes, see below.
- **Agent Router:** shows whether OpenCode and the Agent Router are installed. You configure the router in its own tool.
- **Help & FAQ:** short answers with a search.
- **Settings:** light or dark mode, navigation with or without labels, session list on or off. The dashboard
  starts in dark mode and remembers your choices in this browser. Settings also lists which optional
  tools it found on your computer.

The buttons at the bottom of the bar switch light mode and the session list directly.

## Manage Docker Sandboxes (experimental)

Open **Sandboxes** in the left navigation to create, start, stop and remove local
[Docker Sandboxes](https://docs.docker.com/ai/sandboxes/), and to manage their secrets and network access. You need `sbx` and a Docker login (`sbx login`).
Set `SBX_BIN` if the dashboard doesn't find `sbx`. **These actions change your real sandboxes.** The
dashboard calls `sbx` for this only while the panel is open.

![Sandboxes: four sandboxes with agent, status and actions, two of them running](docs/screenshots/10-sandboxes.png)

- A new sandbox gets one project folder below your home directory, your global sbx secrets and, if you
  registered it, the filtered IntelliJ access `idea-safe`.
- Only stopped sandboxes can be removed. The project folder stays, everything else in the sandbox is lost.
- **Edit:** add or remove ports and folders of an existing sandbox. Ports are only reachable from your computer,
  folders are read-only unless you allow changes. Agent, kits, CPUs and memory are fixed in sbx, so changing them
  deletes the sandbox and creates it again. You see first what stays and what is lost. The new settings are tried
  in a second sandbox before the old one is removed. These changes are not written to a project's `sbxenv.yaml`.
- **Secrets:** add, replace or delete sbx secrets for all sandboxes or for one. The dashboard passes the value
  to `sbx` and never shows or stores it. Secrets named `mcp:…` belong to sbx and can't be changed here.
- **Domains:** allow or block a domain. This always applies to **all** sandboxes. sbx can only remove a whole
  rule, so the panel names the other domains that would go too and asks first.
- **Network log:** see which hosts the sandboxes tried to reach, and allow a blocked one from there.
- **New sandbox** offers two ways. *Step by step* asks for project, agent, starting point and kits, then shows
  the resulting `sbxenv.yaml`. Create the sandbox right away or save the file. Ports, limits, environment
  variables, commands on this computer and changes to the text only work through the file.
  *Your own sbxenv.yaml* lets you type, paste, load an example or open the file of a project, and shows what
  sbx would set up. The file can run commands on your computer, so the dashboard never applies it. You copy
  the command and confirm sbx's plan in your terminal.
- **Kits:** pick the kits of [Agent Sandbox](https://github.com/mgoericke/javamark-agent-sandbox/tree/main/kits)
  from a list or enter any other kit, check what a kit does, and set which sources sbx accepts. sbx loads the
  listed kits from GitHub. The settings apply to every new sandbox.
- Use Chrome, Edge, Firefox or Safari on the same computer and under the same user account. Other
  programs are refused. Don't forward or proxy the dashboard port. Linux needs `lsof`.

![New sandbox, step 3 of 4: choosing kits such as Node.js, Undo and Quality gate](docs/screenshots/11-new-sandbox.png)

The Overview loads the install button for the IntelliJ plugin from plugins.jetbrains.com in a separate frame.
It has no access to the dashboard. JetBrains sees that request, like any visit to its site.

GitHub and GitLab as a source and the IDE access settings stay in the standalone
[Agent Sandbox](https://github.com/mgoericke/javamark-agent-sandbox) tool. The sbx code in
[`src/lib/agent-sandbox`](src/lib/agent-sandbox/NOTICE.md) is copied from there (Apache-2.0).

## Follow Claude Code in Docker Sandboxes (experimental)

Start the dashboard with `--auto-sandboxes` to include **all running Claude sandboxes**, including ones
started later:

```bash
npx javamark-agent-dashboard --auto-sandboxes
```

For a fixed list, use `--sandbox shop-dev --sandbox another-box` instead. From a checkout, both work with
`node bin/cli.mjs`. Use the names of running Claude sandboxes from `sbx ls`. Host Claude Code,
Codex and OpenCode sessions remain available. The sidebar labels each sandbox by name.
Use **Environment** to choose all sessions, Host or one sandbox, then narrow by
project. Share a filtered view with `?env=host` or `?env=sbx:shop-dev`.
Without either option, the dashboard reads no sessions from sandboxes.

Only select trusted sandboxes. The CLI checks the running state before using
`sbx exec` to read main Claude JSONL transcripts every three seconds. No mount,
agent plugin or extra port is required. The dashboard keeps unmasked temporary
copies in a private folder and deletes them when it stops (Ctrl+C or closing the
terminal). A forced kill can leave files behind.
Sandbox summaries are excluded from the persistent index. If a sandbox goes
offline, the last snapshot remains visible and the CLI warns you.

Per sandbox the first version scans the 100 newest main transcripts, up to 32 MiB
per file and 128 MiB total. Separate subagent files, live hooks, Codex
sessions and OpenCode databases inside sandboxes are not imported.

## Keyboard

| Key | Action |
| --- | --- |
| `Space` | Play / pause |
| `←` `→` | Previous / next step |
| `Shift` + `←` `→` | Previous / next turn |
| `1`–`4` | Speed 1× / 2× / 4× / 8× |
| `C` | Camera follows the activity |
| `W` | Pulse effects in Agent Flow on / off |
| `F` | Fullscreen |
| `Esc` | Close details, leave fullscreen |
| `J` `K` | Next / previous session |
| `?` | Legend and shortcuts |

## Options

```bash
npx javamark-agent-dashboard --port 4000 --no-open
```

| Option / variable | Default | Meaning |
| --- | --- | --- |
| `--port`, `PORT` | `3737` | Port on 127.0.0.1 |
| `--no-open` | | Don't open the browser |
| `--rebuild` | | Rebuild the app before starting |
| `--auto-sandboxes` | off | Follow the Claude Code sessions in [all running Claude sandboxes](#follow-claude-code-in-docker-sandboxes-experimental) |
| `--sandbox <name>` | | Follow only this running Claude sandbox; repeat it for more |
| `SBX_BIN` | `sbx` on the PATH | Where the **Sandboxes** area finds `sbx` |
| `AGENT_DASHBOARD_HOME` | `~/.javamark-agent-dashboard` | Where live hook events are stored (SQLite) |
| `CLAUDE_PROJECTS_DIR` | `~/.claude/projects` | Where Claude Code transcripts are read from |
| `AGENT_DASHBOARD_URL` | `http://127.0.0.1:3737/api/events` | Hook target, if the dashboard runs on another port |
| `AGENT_DASHBOARD_SHELL_DIFFS=0` | on | Plugin: don't capture git diffs around Bash calls |
| `AGENT_DASHBOARD_SHELL_DIFF_KB` | `32` | Plugin: longest diff sent per file changed by a Bash call |
| `--projects`, `CLAUDE_PROJECTS_DIR` | `~/.claude/projects` | Transcript folder (same as above, as a flag) |
| `--codex-dir`, `CODEX_SESSIONS_DIR` | `$CODEX_HOME/sessions` or `~/.codex/sessions` | Where Codex rollout files are read from |
| `--no-codex`, `AGENT_DASHBOARD_CODEX=0` | | Don't read Codex sessions |
| `--opencode-dir`, `OPENCODE_DATA_DIR` | `~/.local/share/opencode` (or `$XDG_DATA_HOME/opencode`) | Where OpenCode's `opencode*.db` is read from |
| `--no-opencode`, `AGENT_DASHBOARD_OPENCODE=0` | | Don't read OpenCode sessions |
| `--no-mask-secrets`, `AGENT_DASHBOARD_MASK_SECRETS=0` | masking on | Show secrets unmasked (see [Privacy](#privacy)) |
| `--project`, `AGENT_DASHBOARD_PROJECT` | all projects | Default project filter: a path (`.` = current folder) or a folder name; `?project=all` in the URL shows everything again |

### Limits

Transcripts can grow to gigabytes (request blobs, huge tool outputs). The dashboard
never reads a file whole: it streams transcripts line by line, keeps only a capped
amount of text per event, and remembers session summaries in its SQLite file, so
it runs with Node's default memory even with hundreds of sessions. A session that
hit a limit shows a note under its title, and shortened texts end with
"… (N more characters not loaded)".

Shortened texts (tool output and input, prompts, replies, thinking, subagent tasks)
have a **Load full text** button in the Agent Timeline and the Agent Inspector. It
reads just that one field from the transcript (or OpenCode's database), 256 KB at a time, without loading the
session again; **Download** saves the whole field as a file. Tool results whose
transcript line was skipped as too large offer **Download raw transcript line**
instead. Live hook events are shortened when they are stored, so their full text
is not available.

| Flag | Variable | Default | Meaning |
| --- | --- | --- | --- |
| `--max-line-mb` | `AGENT_DASHBOARD_MAX_LINE_MB` | `8` | Transcript lines above this size are skipped; their tool call is marked as not loaded |
| `--max-text-kb` | `AGENT_DASHBOARD_MAX_TEXT_KB` | `32` | Text kept per tool output, message, thinking block or tool input |
| `--cache-mb` | `AGENT_DASHBOARD_CACHE_MB` | `256` | Memory for fully loaded sessions (least recently viewed are dropped first) |
| `--page-size` | `AGENT_DASHBOARD_PAGE_SIZE` | `100` | Sessions per page in the sidebar ("Show more" loads the next page) |

`npm run stress` writes about 3 GB of synthetic transcripts (500 sessions, two
500 MB files, one with a 600 MB line) to `.demo/stress` to try this out.

Without the plugin you can register the hook yourself: add
`node /path/to/javamark-agent-dashboard/plugin/scripts/hook.mjs` as a `command` hook for
`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`,
`Notification`, `SubagentStop` and `Stop` (see [`plugin/hooks/hooks.json`](plugin/hooks/hooks.json)).

## Keeping old sessions

The dashboard replays what the agents already wrote to disk, so it can only show sessions
that still exist there.

- **Claude Code deletes transcripts after 30 days.** Files in `~/.claude/projects` older
  than [`cleanupPeriodDays`](https://code.claude.com/docs/en/claude-directory#cleaned-up-automatically)
  (default `30`) are removed without a prompt. To keep sessions around for replay, raise it
  in `~/.claude/settings.json` before they age out:

  ```json
  {
    "cleanupPeriodDays": 3650
  }
  ```

  The minimum is `1`; `0` fails validation, so use a large number to keep transcripts
  practically forever. Sessions started or continued in Claude Desktop or Cowork are
  kept at any age by default.
- **OpenCode keeps sessions until you delete them.** It has no retention setting and no
  automatic cleanup, so its database grows over time but nothing disappears.

## Privacy

- **Transcripts are plain text and can contain secrets.** If a session read a `.env` file
  or a command printed a token, that value is in the Claude Code or Codex transcript or the
  OpenCode database (and in the hook events). The dashboard therefore **masks obvious
  secrets** in everything it shows and serves (Agent Timeline, Agent Inspector, diffs, full
  text and downloads, Agent Pulse, live events): well-known token formats (Anthropic,
  OpenAI, GitHub, GitLab, AWS, Google, Slack, Stripe, npm, Hugging Face, JWTs, private key
  blocks, `Bearer` headers, passwords in URLs) and values of keys named like `*_TOKEN`,
  `*_SECRET`, `*PASSWORD`, `*API_KEY` in `.env` lines, JSON, YAML and code. They show as
  `••••••••`, and the session header says how many values were masked. The transcripts
  themselves are never changed. This is a heuristic that catches the obvious cases, not
  every secret, so still check screenshots, recordings and downloaded texts before you
  share a replay. To see the raw values, start with `--no-mask-secrets` (or
  `AGENT_DASHBOARD_MASK_SECRETS=0`). Claude Code's docs list ways to reduce this at the
  source, such as deny rules for credential files
  ([plaintext storage](https://code.claude.com/docs/en/claude-directory#plaintext-storage)).
- Transcripts and hook payloads contain your prompts, tool inputs and outputs
  (file contents, command output). They never leave your machine: the server binds to
  127.0.0.1 and makes no outbound requests of its own. If you use **Sandboxes**, `sbx` does, and your
  browser loads the IntelliJ button from JetBrains. Next.js telemetry is disabled by the CLI.
- Hook events and the session summaries shown in the sidebar (title, counts, changed
  file names) are stored in `~/.javamark-agent-dashboard/events.db`. Delete the folder
  to wipe them.
- The plugin only sends hook events to the dashboard on your machine: the hook script
  accepts `127.0.0.1`, `localhost` or `::1` as the target host and ignores anything else.
  The plugin lives in [`plugin/`](plugin/) with its own [README](plugin/README.md).

## How it works

![How it works: Claude Code transcripts and hooks, Codex rollouts and the OpenCode database flow through the dashboard server into the browser views](docs/how-it-works.svg)

<sub>Source: [`docs/how-it-works.mmd`](docs/how-it-works.mmd) (Mermaid). Regenerate with `npx -y @mermaid-js/mermaid-cli -i docs/how-it-works.mmd -o docs/how-it-works.svg -b white`.</sub>

- [`src/lib/claude/parser.ts`](src/lib/claude/parser.ts) turns Claude Code transcripts
  into a small event schema ([`src/lib/schema.ts`](src/lib/schema.ts)): prompts,
  replies, thinking, tool calls, file changes with diffs, subagents, token usage.
  Format quirks are documented at the top of the file.
- [`src/lib/codex/parser.ts`](src/lib/codex/parser.ts) reads Codex messages, available
  reasoning summaries, tool calls and results. It counts changes in cumulative
  usage, splitting out cached input and keeping reasoning within output.
  It reads commands and patches inside `exec` calls, including test results and
  file diffs. It groups child rollouts under their recorded parent thread.
  Dashboard IDs use a `codex-` prefix.
- [`src/lib/opencode/parser.ts`](src/lib/opencode/parser.ts) does the same for
  OpenCode's database rows (both the 1.x `message`/`part` tables and the 2.x
  `session_message`/`session_part` tables); the database is opened read-only.
- [`src/lib/graph.ts`](src/lib/graph.ts) builds and lays out the flow graph on the
  server; the browser gets nodes, edges and timestamps, not the full events.
- Live hook events are stored with `node:sqlite` (no native build), merged with the
  transcript (deduplicated by tool-use id) and pushed to the page via Server-Sent
  Events.

Built with [Next.js](https://nextjs.org), [React Flow](https://reactflow.dev),
[Motion](https://motion.dev) and [Shiki](https://shiki.style).

### API

| Route | Description |
| --- | --- |
| `GET /api/sessions` | Sessions with summaries, newest first, plus the project list: `?project=<path\|name\|all>` filters, `&offset=&limit=` pages |
| `GET /api/sessions/[id]` | `{ summary, events }` of one session |
| `GET /api/sessions/[id]/nodes/[nodeId]` | What was processed in one graph node |
| `GET /api/sessions/[id]/text?event=…&field=output\|input\|text\|prompt` | Full text of one shortened field: `&offset=&length=` for a chunk, `&download=1` for a file, `&raw=1` for a skipped transcript line |
| `POST /api/events` | Receives Claude Code hook payloads |
| `GET /api/events?sessionId=…&since=<seq>` | Stored live events, incrementally |
| `GET /api/stream` | Server-Sent Events: `live`, `session-updated`, `ping`; `?project=` limits them to one project |
| `GET /api/pulse` | Agent Pulse snapshot: the live sessions (or the most recent one) with their latest events, files in orbit, rates and Agent Health; `?project=`, `?s=<id>` pins one, `?max=` (1–6) |
| `GET /api/health` | `{ app, ok }` |

## Development

```bash
npm install
npm run dev        # http://127.0.0.1:3737
npm run demo       # demo sessions only, http://127.0.0.1:3738
npm run demo:live  # two made-up sessions playing live, http://127.0.0.1:3740/pulse
npm test
npm run lint
npm run typecheck
```

`npm run demo` writes made-up Claude Code, Codex and OpenCode sessions to `.demo/` and starts
the dashboard on them, without touching your own sessions. Examples of Agent
Health at work:

- **Fix the crash when the catalog is empty** (`inventory`): Codex runs pytest,
  patches the failing function and reruns the tests successfully.
- **Fix the failing CI build** (`data-pipeline`): a possible loop (the same failing
  build three times), an 11-minute idle gap, a long-running e2e run and an
  interrupted end.
- **Fix the price rounding bug** (`shop-api`): red test runs, the agent changing the
  expected value in the test after a failure, "all tests pass" on a red run, a green
  run after the user objects (the agent reverts its test change, which is not
  flagged), and finally "tests are green" after a change that was never tested.

`npm run demo:live` streams two made-up Claude Code sessions into `.demo/live` in real
time (a coupon feature with a red and a green test run and a subagent, and a build fix
that runs into a possible loop) and starts over a little after they finish, so Agent
Live and Agent Pulse have something to show. `node scripts/demo-live.mjs <dir> --speed 4`
plays them faster.

## License

[MIT](LICENSE)
