# Offer gated tools directly, and register only classified MCP tools

The model reaches approval-gated actions through the real MCP tool — `gmail__send_message`, `gmail__reply`, `gmail__forward`, `calendar__delete_event`, `calendar__update_event`, `calendar__respond_to_event` — behind the same `beforeTool` gate. Muse no longer wraps them in `approved_send` or `approved_delete_event`.

Hiding `send_message` from the model while offering a wrapper that called it did not reduce authority: the wrapper was offered, so the model could still ask to send. It only made one action consume two tool tasks and two budget slots, and it made the owner-only rule impossible to satisfy because `approved_send` carried a `draftId` instead of a recipient. Direct calls keep one action, one task, one budget charge, and one place where `isOwnerOnly()` can see the real recipients. Separately, the pending list had to run the same `needsApproval()` predicate as the hook so an invite-bearing `calendar__create_event` is not invisible while it waits.

Unclassified MCP tools are no longer registered with `deferred: true`. `mymuse` has no Tool Search and no code path that would ever load them, so a deferred tool is only an unreachable surface with a gate around it. Unknown tools fail closed by not existing; a new Google tool becomes available only when it is classified in the exposure table. This supersedes the "never offered to the model" consequence for the listed gated tools in ADR-0004 and the deferred-tool consequence in ADR-0006.

## Consequences

- The model sees safe tools (15) and approval-gated tools (6). Six more destructive tools stay callable from code but are not offered; unknown tools are not registered.
- `needsApproval(call)` is the one predicate used by both `beforeTool` and `pending()`, covering static classification and argument-dependent calendar invitations.
- A call that needs an Approval reserves the daily budget once, on the tool task the Owner approves or denies.
- Adding a new Google MCP tool is a deliberate exposure edit, not an automatic capability.
