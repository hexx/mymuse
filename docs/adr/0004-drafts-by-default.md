# Muse drafts by default and never sends without Approval

The only outbound action Muse takes unattended is creating a Draft. Sending mail, deleting events, and anything else that cannot be undone require an Approval from the Owner, enforced by the runtime rather than by the prompt.

An always-on agent reads untrusted input — every inbound email is attacker-controlled text — and acts while nobody is watching. A prompt that says "ask before sending" is a suggestion a successful injection can override; a tool that is not callable is not. The line is drawn on reversibility: composing, labelling, and creating calendar events are recoverable and allowed; sending, deleting, and trashing are not.

## Consequences

- `send_message`, `delete_event`, `apply_sensitive_message_label`, and `apply_sensitive_thread_label` are registered but never offered to the model, so only code can reach them.
- An opted-in send parks the tool call on a signal and resumes when the Owner approves; the Approval is recorded in the Trace either way.
- Google's own form elicitation can still block an approved call. Muse surfaces it to the Owner instead of auto-accepting it.
