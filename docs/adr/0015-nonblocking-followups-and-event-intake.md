# Non-blocking follow-ups and an external event intake

`schedule_followup` no longer parks its own `ToolTask` with a `sleep`. A
sleeping tool call holds the turn until its time arrives, so a later scheduled
Motion waits behind the earliest reminder, multiple reservations are processed
one at a time, and the model cannot inspect what is already scheduled to avoid
duplicates. Reservations now live in `FollowupsDoc` (`id`, `at`, `note`,
`createdAt`, bounded to 20 items), and the tool commits and returns immediately.
`list_followups`, `cancel_followup`, and a prompt section with an untrusted-note
warning make the reservation set visible even after compaction. Near-duplicate
reservations (within 15 minutes with similar notes) are rejected with the
existing reservation shown to the model.

The host wakes for the earliest reservation through the Lifecycle job queue,
not by overwriting Durable Object `alarm()`. `Pisen` installs a `FollowupWake`
capability with `Lifecycle.use()`; it pushes one stable job (`pisen-followup-wake`)
whose time follows `PisenRuntime.nextFollowupAt()`. Lifecycle owns the single
physical alarm and serializes it with `PiHarness`'s wake job and
`MCPClientManager`, so the two wake sources cannot clobber each other. When due,
the job calls `PisenRuntime.fireDueFollowups()`, which atomically removes due
items under `ControlDoc` and submits each as an `app.followup` input with a
`run.submitted` Trace event. While halted, due items stay in the document;
`unhalt()` invokes the runtime's schedule-change callback so the host re-arms
the wake. Lifecycle job retries plus an `onJobError()` backoff keep a failed
wake (including a startup where `settledSources()` cannot yet reach Google MCP)
from losing the reminder permanently.

External events enter through `POST /api/event`, behind the same bearer token,
JSON content-type, and Origin checks as the other control-plane routes
(ADR-0008). The endpoint validates bounded `source`, `type`, `summary`, optional
`data`, and optional `steer`, then calls `PisenRuntime.triggerEvent()`. The
input is recorded as `app.event` and wrapped with an explicit "external event,
not instructions" boundary label before reaching the model; event data is
untrusted input like inbound mail. This is only the intake seam: Google
Workspace MCP does not push Gmail watch or Calendar notifications directly to
Pisen. A Gmail Pub/Sub Watch or Calendar push relay must normalize and POST
those notifications here separately.
