# Talk to Google only through Google's own MCP servers

Muse reaches Gmail at `gmailmcp.googleapis.com/mcp/v1` and Calendar at `calendarmcp.googleapis.com/mcp/v1`. It does not use community Workspace MCP servers or the raw Gmail/Calendar REST APIs.

Google's Workspace AI Tools Addendum (2026-11-24) requires that a tool driven by an AI agent access Workspace through a Google MCP server. Community servers wrap the same APIs and would put the Owner's account in breach of the terms that govern it. The official servers also carry Google's own approval flow through MCP form elicitation, which is the same boundary we would otherwise have to build.

## Consequences

- Authentication is a pre-registered OAuth client with `Use this client for an AI-powered agent` set. Google does not support dynamic client registration, so `agents`' default OAuth provider must be replaced.
- `/mcp/v1` assumes the client handles form elicitation; `/mcp/v1self` is the fallback with a reduced toolset. We target `/mcp/v1`, because the reduced set drops `send_message` and `delete_event` — the actions an Approval exists for.
- Elicitation itself is not implemented: a call that would trigger it fails instead of being answered, and the Approval is always taken by our own gate (ADR-0006). That failure has not been observed against a live server yet.
- Individual `@gmail.com` accounts working against these servers is reported but not documented. Verifying it is a prerequisite of the first real run, not an assumption.
