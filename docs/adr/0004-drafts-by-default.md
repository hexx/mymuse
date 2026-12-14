# Muse drafts by default and never sends without Approval

> Superseded in part by [ADR-0009](./0009-direct-approval-tools-and-known-only-mcp.md): approval-gated send/reply/forward/delete/update/respond tools are offered to the model directly, still behind the Approval gate; unknown MCP tools are not registered.

The only outbound action Muse takes unattended is creating a Draft. Sending mail, deleting events, and anything else that cannot be undone require an Approval from the Owner, enforced by the runtime rather than by the prompt.

An always-on agent reads untrusted input — every inbound email is attacker-controlled text — and acts while nobody is watching. A prompt that says "ask before sending" is a suggestion a successful injection can override; a tool that is not callable is not. The line is drawn on reversibility: composing, labelling, and putting a block on Muse's own calendar are recoverable and allowed; sending, deleting, trashing, RSVPing, and inviting attendees are not.

## Consequences

- `send_message`, `reply`, `forward`, `delete_event`, `update_event`, `respond_to_event`, and the sensitive-label tools are registered but never offered to the model, so only code can reach them.
- Creating an event is offered to the model, but the gate takes over as soon as the arguments carry attendees: an invitation reaches a person.
- An opted-in send parks the tool call on a signal and resumes when the Owner approves; the Approval is recorded in the Trace either way.
- Google's own form elicitation can still block an approved call. Muse does not answer it: the call fails rather than being auto-accepted, and the Owner is told that it did.
