# Observed behavior is a structured Trace and trajectory Evals

Every run, model response, tool call and result, Approval request and decision, KPI sample, and harness Report is emitted as a structured Trace event from the shared core. `JsonlTrace` appends one JSON object per line on the Node host; the Worker host emits structured JSON logs and keeps the newest 200 events in its Durable Object storage. `onReport` is connected on both hosts.

The Goal's KPI is computed deterministically from `gmail__search_threads` results using the same `unanswered` config the prompt states, rather than trusting the model's self-report. Evals run the same `MuseRuntime` against scripted Gmail/Calendar fixtures with a real model and score the trajectory (tools called, drafts created) and result (digest contents, KPI). A scripted model exercises the eval runner itself in `npm test`; `npm run eval` is the real-model suite.

## Consequences

- A run that nobody watched can be reconstructed afterwards from one trace file without scraping logs from two hosts.
- Trace writes are observability and never fail a run; Node serializes its appends so lines do not interleave.
- Evals can score the path, not only the final text, because tool calls and approvals are first-class events.
- The KPI is derived only when a search result has a shape the parser understands and says the newest message is inbound; an unrecognized MCP shape yields no KPI sample rather than a guessed number.
- Trace events carry IDs, tool names, argument keys, character counts, and KPI numbers — not message bodies, tool arguments, or output text — so the JSONL file and Worker logs do not become a second copy of the Owner's mail.
