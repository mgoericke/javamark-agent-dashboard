# Dashboard platform shell

## Decision

Keep Sessions at / with the existing query parameters, server components, streaming and replay. The client shell owns only navigation and browser preferences. React Activity preserves session state and suspends effects while another panel is open. Agent Pulse remains a separate screen at /pulse. The footer uses the dashboard build metadata.

The local reference on port 3742 uses synthetic data. Its source is archived separately as dashboard-reference-3742.tar.gz. Production code must not load its frames, fixtures or configuration handlers.

## Integration boundaries

- The dashboard owns presentation, session discovery and the local HTTP endpoint.
- The dashboard manages the sandbox lifecycle, secrets, allowed domains, kits and environment files with its own module, see below. The standalone Sandbox tool keeps repository sources and the IDE access settings and is never changed for the dashboard. Session discovery from PR #29 remains opt-in via the CLI. Merely opening the dashboard must not start Docker or copy sandbox data.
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

## Managing sandboxes

The Sandboxes panel lists, creates, starts, stops and removes local sandboxes. The sbx logic in src/lib/agent-sandbox is copied from javamark-agent-sandbox (Apache-2.0, see NOTICE.md there). That repository stays standalone and is not a dependency.

- src/lib/sandbox-manager.ts runs actions in the background, one at a time per sandbox, because creating one can download an image for minutes. The panel polls the state. Failures stay visible until dismissed. A dashboard restart forgets them.
- The API is a Pages route, since only that gives access to the client socket. It requires the loopback Host, same-origin Fetch Metadata, a custom header and, for writes, the exact Origin.
- src/lib/local-peer.ts then checks that the client socket belongs to a known browser process of the same OS user (lsof, PowerShell on Windows). This keeps out port forwarders, containers and command line tools. A process name is no proof of identity, so it does not stop malicious code already running under this account.
- The start page refuses to be framed.
- src/lib/sandbox-access.ts covers secrets, allowed domains and the network log. Secret values only travel from the form to sbx; responses carry the hint sbx reports. It refuses secrets named `mcp:…`, because sbx manages them for MCP servers such as the IntelliJ access.
- sbx can only remove a whole network rule. Each domain therefore lists the others in its rule, and removal is refused with 409 unless the request names all of them. Domain notes live in memory, because sbx has no field for them.

The area's styles are in src/components/sandboxes.css, all below `.sandbox-area`, so they can't change sessions or other panels.

- src/lib/sandbox-kits.ts covers kits, the five sbx settings for them and sbxenv.yaml. A file is only saved if its content is still the one the editor started from. `sbx env plan` checks it; `sbx env run` is only offered as a command to copy, because the file can run commands on the host.
- src/lib/sandbox-catalog.ts lists the kits of javamark-agent-sandbox, and src/lib/agent-sandbox/examples.ts holds its environment files unchanged. Both are part of the package, because npx users have no checkout. Update them by hand when that repository changes.
- src/components/SandboxNew.tsx is the only way to a new sandbox. It offers SandboxWizard.tsx (guided, the default) and SandboxEnvFile.tsx (own file). They are not separate pages in the navigation.
- src/components/SandboxWizard.tsx creates a sandbox either directly or through a file. `sbx create` can't do everything a file can, so the direct way is blocked with a reason instead of dropping settings.
- src/lib/sandbox-edit.ts changes existing sandboxes. Ports and folders use `sbx port` and `sbx mount`. Everything else needs a new sandbox: the settings are tried as `NAME-recreate-test`, which is removed again, then the old sandbox is removed and created with its ports and folders. The browser sends the id of the sandbox the user confirmed, and the old one is only removed if it is still that one and stopped. If the last step fails, the overview shows the `sbx create` command. bin/sandboxes.mjs skips the test name. With the kit claude-sessions, an empty history folder of the test name stays in sbx's data.
- sbx reports no kit arguments, environment variables or image of a sandbox, so the form can't fill them in and says so. `sbx secret ls` can take half a minute, so secrets and rules load apart from the other details.
- Pages of the area must not jump. useList and useKept in sandbox-ui.tsx remember data and input in memory across pages, the scrollbar keeps its space, and texts that appear later have a reserved line.
- src/components/PluginWidget.tsx embeds JetBrains' install button as a cross-origin frame. Do not load JetBrains' mp-widget.js instead: it would run with access to transcripts and the sandbox API. The frame needs allow-same-origin, without it JetBrains' page stays blank. This keeps its own origin, not the dashboard's.
