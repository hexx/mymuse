> Superseded by [ADR-0012](0012-cloudflare-is-the-only-host.md).

# One host-agnostic core, two hosts

Muse's domain logic — tools, prompt sections, Memory, policy, approval rules — lives in a host-agnostic core. Two thin hosts run it: a Node host on SQLite, and a Cloudflare Durable Object host on `PiHarness` + `Lifecycle`.

Durability claims are only worth what we can observe, and this environment has no Cloudflare credentials; the Node host is the one we can crash on purpose and restart. The Durable Object host is the one that actually stays always-on in production. Building only one of them would either make the durability untestable or make the always-on story fictional.

## Consequences

- The core may not import `cloudflare:workers`, and the Worker host may not import Node built-ins. Anything that differs (storage, MCP transport, clock, alarm) is a seam in the core.
- The Node host cannot use `agents`' `MCPClientManager`; it talks to MCP through the MCP SDK. The Worker host cannot use the MCP SDK's transports the same way. The MCP bridge is therefore shared, and only the transport is per-host.
