# The control plane is governed like the agent

The HTTP surface that halts Muse, approves a send, and starts a Motion is protected by a bearer token and answers only same-origin JSON requests. Anonymous access is never allowed: a Worker without `MYMUSE_TOKEN` refuses to serve. All routes go through one `handleRequest` in `src/routes.ts`.

`beforeTool` governs what Muse does to the Owner's mail; it governs nothing about who can tell Muse to stop or to send. That surface is reachable from a browser, and a browser will happily let any page it loads POST to a public endpoint without a preflight. A dashboard that can approve a send is part of the agent's authority, so it is held to the same standard: refuse by default, in one place (`src/routes.ts`).

## Consequences

- A Worker without a token refuses to serve rather than exposing the kill switch.
- Mutating routes require `content-type: application/json`, which forces a CORS preflight a hostile page cannot complete, and a foreign `Origin` is rejected even then.
- The Google OAuth origin allowlist lives in `src/core/mcp/origins.ts`, so a token cannot be sent to any origin but Google's.
