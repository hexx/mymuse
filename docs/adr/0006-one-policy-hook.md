# Governance is one `beforeTool` hook, not a set of tool-side checks

Every rule that bounds what Muse may do — the halt flag, which tools the current principal may call, the daily call budget, and which actions need an Approval — is enforced in a single `hook(ToolTask, { beforeTool })`.

Pi runs `beforeTool` before every tool call, including calls the model makes and calls other tools make, and a `block` or `sleep` there ends the call before any side effect. That makes the hook the one place where a policy cannot be forgotten by a new tool, bypassed by a rewritten prompt, or lost when a tool is added from MCP at runtime. Tools that check their own permissions would each have to get it right; MCP tools cannot check at all, because we do not own them.

## Consequences

- Approval is a `beforeTool` park (`sleep` on an `approvals.decision` signal) keyed by the arguments it saw, rather than logic inside each dangerous tool.
- A tool that needs to be permitted in some contexts and blocked in others encodes that in the hook's allowlist, not in `callers`.
- The hook rereads its documents on every wake, so halting or changing the budget takes effect on the next call without a redeploy.
- Which tools the model may see is a hand-maintained classification that fails closed: a tool nobody classified is hidden from the model *and* gated behind an Approval, and replay safety comes from our own read-only list rather than from the server's `readOnlyHint`.
