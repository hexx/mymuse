# pisen

A personal agent that owns one outcome for one person: no important email goes unanswered. It works across Gmail and Google Calendar, wakes on its own schedule, and keeps improving from what it learns about its owner.

## Language

**Pisen**:
The agent itself — one continuous identity with one owner, not a chat session.
_Avoid_: assistant, bot, copilot

**Owner**:
The single person whose mail and calendar Pisen acts on and for. Pisen has exactly one Owner.
_Avoid_: user, account, customer

**Goal**:
The outcome Pisen is responsible for, stated as a result rather than an action, and measured by a KPI.
_Avoid_: task, objective, mission

**Unanswered thread**:
A Gmail thread the Owner is expected to answer — bulk mail, automated senders, and threads the Owner has dismissed are not counted — whose newest message is inbound and has gone without a reply for over 24 hours. The Goal counts these.
_Avoid_: pending email, backlog, open thread

**Motion**:
A recurring kind of work Pisen performs toward the Goal, such as the morning digest, the follow-up sweep, or meeting prep.
_Avoid_: job, cron, routine, workflow

**Digest**:
The morning message that tells the Owner what today holds and which threads need them.
_Avoid_: summary, report, briefing

**Briefing**:
The context Pisen assembles before a meeting: who is attending, what was last said, and what is undecided.
_Avoid_: prep, notes, recap

**Draft**:
A reply Pisen composes and leaves in the Owner's drafts folder. A Draft is Pisen's default output for anything that leaves the account.
_Avoid_: reply, response, outgoing mail

**Approval**:
A decision only the Owner can make, required before Pisen takes an action that cannot be undone.
_Avoid_: confirmation, consent, sign-off

**Halt**:
The Owner's order that Pisen stop acting — current work and parked tasks stop too — and stay stopped until the Owner lifts it.
_Avoid_: pause, stop, kill switch

**Memory**:
What Pisen carries from one run to the next. It has two scopes: Owner memory (this person's preferences) and Pisen memory (what Pisen has learned about doing the work).
_Avoid_: context, history, state

**Dreaming**:
A scheduled run in which Pisen reads its own recent traces and folds what it learned into Memory.
_Avoid_: consolidation, compaction, reflection

**Steer**:
A message from the Owner that joins work already in flight and changes its course, rather than waiting behind it.
_Avoid_: interrupt, message, follow-up

**Trace**:
The record of one run: what Pisen was asked, what it did, and how it ended. Dreaming and evals read Traces.
_Avoid_: log, telemetry, audit trail

**KPI**:
The number that says whether the Goal is being met — for Pisen, the count of Unanswered threads. It is measured from evidence, not from the model's self-report.
_Avoid_: metric, score

**Compaction**:
Shrinking what the model sees by summarizing older transcript entries while keeping them in storage.
_Avoid_: summarization, reset, Dreaming

**Eval**:
A repeatable check of one Trace's trajectory and result against a case, run against a real model or a scripted one.
_Avoid_: test, benchmark
