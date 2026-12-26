# Dashboard platform shell

## Decision

Keep Sessions at / with the existing query parameters, server components, streaming and replay. The client shell owns only navigation and browser preferences. React Activity preserves session state and suspends effects while another panel is open. Agent Pulse remains a separate screen at /pulse. The footer uses the dashboard build metadata.

The local reference on port 3742 uses synthetic data. Its source is archived separately as dashboard-reference-3742.tar.gz. Production code must not load its frames, fixtures or configuration handlers.

## Integration boundaries

- The dashboard owns presentation, session discovery and the local HTTP endpoint.
- Sandbox owns lifecycle, networking, kits and IDE access. Session discovery from PR #29 remains opt-in via the CLI. Merely opening the dashboard must not start Docker or copy sandbox data.
- Router owns model catalogs, configuration precedence, backups and routing decisions. Configuration writes require a selected environment and explicit confirmation.
- Keep both tools independently installable. Future adapters should report availability and compatible versions before exposing actions. No background service is required by the shell.
- PR #28 changes provider handling and also touches the session page. Preserve its provider-specific behavior when reconciling changes. No Codex support is assumed here.

## Rollout

Start from PR #29 at ebccf6f. The main branch at 9c88e73 also includes documentation changes outside this feature. Next add capability detection, then validate sandbox discovery, integrate management, and finally connect the router. Keep existing session URLs working throughout.

## Smoke checks

Open a session link, switch panels and return. Verify the selected session and filters, keyboard navigation, replay and the separate Pulse link. Check both themes, list visibility, help search and preference persistence. Run npm test, npm run lint, npm run typecheck and npm run build before release.

## Optional integration discovery

Open Settings for a host overview or a tool panel for a focused view. Check again reads fresh metadata. The dashboard never executes discovered tools, reads Sandbox UI tokens, starts services or installs packages during these checks.

The dashboard looks for sbx, opencode, agent-sandbox-ui and javamark-agent-router on its own PATH. Versions come from package metadata or recognizable Homebrew and mise install paths. An unknown version is omitted. For local development, give the dashboard absolute paths to the Sandbox web-ui package and the built Router package at startup. Explicit paths take precedence over PATH.

```sh
AGENT_DASHBOARD_SANDBOX_DIR=/path/to/javamark-agent-sandbox/web-ui \
AGENT_DASHBOARD_ROUTER_DIR=/path/to/javamark-agent-router \
node bin/cli.mjs
```

The global router check follows the installer convention in ~/.local/share/javamark-agent-router/plugin and ~/.config/opencode/opencode.json. It checks registration separately from the standalone configurator. Custom plugin locations, project-only configurations and JSONC files are outside this check. Node requirements apply to the dashboard runtime. Metadata cannot establish whether a service is running, a provider is signed in or an IDE plugin is installed.

GET /api/integrations returns status labels, optional versions and the sandbox discovery flag. No paths, model IDs or configuration values are included.

## Following sandbox sessions

Launch with `--auto-sandboxes` for all trusted running Claude sandboxes, or repeat `--sandbox NAME` for an explicit list. This remains opt-in. The dashboard reads temporary unmasked copies of Claude main transcripts. Normal CLI shutdown removes the copies. See the README for limits.

The Sandboxes panel polls a small CLI status snapshot while open. It distinguishes discovery failure, a failed read, an offline snapshot and a successful scan with no sessions. The count is the number of mirrored files. It does not disclose transcript text or local file paths. Other providers inside sandboxes are outside this iteration.

View sessions opens an environment with all projects selected, so an unrelated host project cannot hide a sandbox session. Changing the environment also clears the current project. Project selection, pagination and session links retain the selected environment.
