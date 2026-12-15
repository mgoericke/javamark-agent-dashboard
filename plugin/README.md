# javamark Agent Dashboard: Agent Live plugin

This Claude Code plugin powers **Agent Live** in the
[javamark agent dashboard](https://github.com/mgoericke/javamark-agent-dashboard), a
local dashboard that shows what your coding agent is doing: session stats (Agent Ledger),
an animated flow graph (Agent Flow), a step-by-step replay (Agent Replay), a timeline
(Agent Timeline) and a detail panel for every tool call (Agent Inspector).

The dashboard already reads your Claude Code transcripts on its own. The plugin makes it
instant: it forwards each hook event to the dashboard, so a running session updates the
moment a tool call starts instead of on the next transcript poll.

## Install

Start the dashboard (Node.js 22.13 or newer):

```bash
npx github:mgoericke/javamark-agent-dashboard
```

Then add the plugin in Claude Code:

```
/plugin marketplace add mgoericke/javamark-agent-dashboard
/plugin install javamark-agent-dashboard@javamark-agent-dashboard
```

Open http://127.0.0.1:3737 and start working with Claude Code.

## What the plugin runs and sends

- **Hooks:** `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`,
  `PostToolUseFailure`, `Notification`, `SubagentStop` and `Stop`. Each runs
  `node` with `${CLAUDE_PLUGIN_ROOT}/scripts/hook.mjs` as its argument (see [`hooks/hooks.json`](hooks/hooks.json)).
- **What it sends:** the hook payload that Claude Code passes on stdin. It can contain
  your prompt, tool inputs and tool outputs. After a `Bash` call it adds the files the
  command changed, with a diff from git (`agent_dashboard_shell_changes`).
- **Git around Bash calls:** before and after each `Bash` call, while the dashboard is
  reachable, it runs `git status` (and `git diff` for changed files) in the repository
  that contains the session's folder. Files that were already uncommitted are hashed and
  copied to a temporary folder (`javamark-agent-dashboard-shell` in your temp
  directory), which is deleted after the call. Each git call stops after 1.5 s; diffs
  are capped at 32 KB per file (`AGENT_DASHBOARD_SHELL_DIFF_KB`). Turn it off with
  `AGENT_DASHBOARD_SHELL_DIFFS=0`. It only reads: it never stages, commits or changes files.
- **Where it sends it:** only to the dashboard on your own machine,
  `http://127.0.0.1:3737/api/events`. You can change the port with the
  `AGENT_DASHBOARD_URL` environment variable, but the script only accepts `127.0.0.1`,
  `localhost` or `::1` as the host and ignores any other address. Nothing is sent to the
  internet.
- **What it never does:** it installs no packages, downloads nothing, does not edit your
  settings and never blocks the agent. Each request has a 1.5 second timeout and the
  script always exits with code 0, so it does nothing when the dashboard isn't running.

The dashboard stores the events in `~/.javamark-agent-dashboard/events.db` on your machine.
Delete that folder to remove them.

## License

MIT, see [LICENSE](LICENSE).
