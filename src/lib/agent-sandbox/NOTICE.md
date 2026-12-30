# javamark-agent-sandbox

Copyright 2026 Mark Göricke. Licensed under the Apache License, Version 2.0 (see `LICENSE` in this folder).

The TypeScript files in this folder are copies of `web-ui/src/` in
[javamark-agent-sandbox](https://github.com/mgoericke/javamark-agent-sandbox) at commit `9f132cf`.
The advisory catalog (`backend/sbx-advisories.json`) and `backend/sbx-security.ts`,
`backend/sbx.ts` and `backend/types.ts` are synced from
[commit `5f8e930c2445`](https://github.com/mgoericke/javamark-agent-sandbox/commit/5f8e930c2445411f6a8cb91a8d6317e60954deb3).
Only the header comment in each file and one `turbopackIgnore` comment in `kits.ts` were added. `examples.ts` holds the files from `kits/examples/`
unchanged. The rest of the dashboard is MIT licensed.

javamark-agent-sandbox stays a standalone tool and does not depend on this copy. To update, copy the
files again, keep these additions and change the commit above and in each header.
