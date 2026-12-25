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
