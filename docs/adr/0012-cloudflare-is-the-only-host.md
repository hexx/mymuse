# Cloudflare is the only Host

Muse deploys only to Cloudflare Workers: one Durable Object running `PiHarness`, `Lifecycle`, and `MCPClientManager`, with Workers AI as the model provider. The Node host and the host-agnostic seams it required are removed. This supersedes [ADR-0001](./0001-two-hosts-one-core.md).

The Node host duplicated a deployment surface — CLI, HTTP server, scheduler, MCP SDK transport, OAuth CLI, JSONL Trace — and every seam it justified (`allowAnonymous` routes, `nextOccurrence` DST scheduling, config-file loading, a second model provider) had to be maintained and tested even though production never used it. Those lines are not free: the second host was the largest part of the codebase that no deploy ever exercised.

Durability does not depend on running a second host. The crash-recovery test still opens pi-durable's SQLite storage in a child process, kills it inside a non-replay-safe tool, and reopens the same file; that is a test harness, not a deployment target. Route behavior is tested by calling `handleRequest` directly against a scripted model and a fake MCP server, and the Worker build is checked with `wrangler deploy --dry-run`.

## Consequences

- `src/hosts/worker/` is the only Host. Core code keeps only the seams tests and evals need (`Storage`, `ToolSource`, `MemoryStorage`), not ones another deployment path needs.
- Every API route requires `MYMUSE_TOKEN`; there is no anonymous loopback mode. A Worker without the secret refuses to serve all routes except `/api/health`.
- The Worker's model provider is the `AI` binding. `MuseConfig.model` names a Workers AI model id and no provider; the real-model eval CLI uses OpenAI directly as a development tool.
- Scheduling lives in `wrangler.jsonc` cron triggers; the Worker cannot reschedule itself from a JSON config file.
- Two Operator/test tools remain outside the Host because Cloudflare has no replacement for them: `scripts/google-auth.ts` mints the Google refresh token, and `test/crash/` observes crash recovery over pi-durable's Node SQLite binding.
- Trace is recorded by `DurableTrace` (structured logs plus the newest 200 events in Durable Object storage); there is no JSONL file or Node Trace sink.
