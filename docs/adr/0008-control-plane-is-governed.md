# The control plane is governed like the agent

The HTTP surface that halts Muse, approves a send, and starts a Motion is protected by a bearer token, answers only same-origin JSON requests, and — on the Node host — refuses a request whose `Host` does not match the address it is bound to. Anonymous access is allowed only on a loopback host, and the Worker host never allows it.

`beforeTool` governs what Muse does to the Owner's mail; it governs nothing about who can tell Muse to stop or to send. That surface is reachable from a browser, and a browser will happily let any page it loads POST to `127.0.0.1` — and DNS rebinding lets that page's `Host` lie. A dashboard that can approve a send is part of the agent's authority, so it is held to the same standard: refuse by default, and make the refusal the same code on both hosts (`src/routes.ts`), with the host-specific part (loopback binding, `Host` check) in the host.

## Consequences

- A public host without a token refuses to serve rather than exposing the kill switch; `allowAnonymous` is a loopback-only convenience, not a mode.
- Mutating routes require `content-type: application/json`, which forces a CORS preflight a hostile page cannot complete, and a foreign `Origin` is rejected even then.
- The Google OAuth origin allowlist lives in `src/core/mcp/origins.ts` and is shared by both hosts, so a token cannot be sent to an origin one host forgot to check.
