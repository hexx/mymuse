# Close the Goal loop with observed state and protect the KPI

The Goal — no Unanswered thread left waiting — needs more than a Trace event that
is written and forgotten. Pisen now keeps a bounded `GoalDoc` holding recent KPI
samples (local date, timestamp, count) and the snapshots of Drafts it created
(`draftId`, `threadId`, recipients, subject, bounded body, creation time, and a
`drafted` / `reviewed` status). A prompt section shows the last few KPI samples
and an index of unreviewed Drafts, with the same untrusted-mail warning as
Memory; `read_goal_state` and `mark_draft_reviewed` let Dreaming read details and
close the loop.

`beforeTool` hooks cannot write documents (ADR-0006), so the `gmail__search_threads`
and `gmail__create_draft` wrappers in the MCP bridge commit Goal evidence through
`api.commit` inside the same `ToolExecutionApi` that already reserves the daily
budget and Draft cap. The Trace hook still emits `kpi.unanswered_threads`, and now
skips the event when the parser returns `undefined`; an unrecognized MCP shape no
longer records a false zero in either the Trace or the Goal document (ADR-0010).

Dreaming's prompt compares each unreviewed snapshot with the current draft, or —
when the Owner already sent it and the draft is gone — with the Owner's actual
sent reply fetched through the thread. It records lessons in Owner/Pisen Memory,
marks the snapshot reviewed, and records a hypothesis in Pisen Memory when the
KPI trend is not improving. `unansweredQuery` no longer uses `-from:me` because
Gmail evaluates threads: a thread the Owner replied to before can still need an
answer after a new inbound message, so the Digest and Sweep prompts check the
newest sender explicitly.

Finally, the KPI must not be gameable by label changes. The exposure table still
offers `gmail__label_thread` and `gmail__unlabel_thread`, but `mutatesGoalLabels()`
marks any call that adds or removes `INBOX` or a configured excluded label as
requiring Approval. That predicate is part of `needsApproval(call, config)`, which
both `beforeTool` and `pending()` call, so the parked label change is visible to
the Owner. This amends ADR-0009's argument-dependent gate set alongside calendar
invitations. Persona and Motion prompts also direct Pisen to use
`schedule_followup` for meeting Briefings and later rechecks without duplicating
a nearby reservation.
