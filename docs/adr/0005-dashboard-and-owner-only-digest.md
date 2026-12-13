# The Owner hears from Muse through a dashboard and one owner-only mail tool

Muse reports through a dashboard served by its own host, and — because a dashboard only works when someone opens it — through a dedicated `send_digest` tool that can send only to the Owner's own address with a fixed template.

The Goal is "no important email goes unanswered", which is worth nothing if nobody notices the digest. Generic `send_message` must stay unreachable by the model (ADR-0004), so the capability is narrowed instead of the policy being relaxed: one tool, one recipient, one shape. A prompt injection that reaches `send_digest` can annoy the Owner and nothing else.

## Consequences

- `send_digest` is the only tool that sends mail unattended, and it is registered with its recipient taken from configuration, not from its arguments.
- Approval requests and briefings use the same two surfaces; no Slack, Telegram, or SMS integration exists yet.
- The dashboard is a single static HTML file so the Worker host needs no build step for it.
