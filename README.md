# mymuse

**Muse** — a persistent personal agent for Gmail and Google Calendar, built on
[Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable) and the
[Cloudflare Agents SDK](https://developers.cloudflare.com/agents/).

Muse owns one outcome: **no email that deserves an answer goes unanswered for
more than a day.** It wakes on its own schedule, drafts replies, briefs the
Owner before meetings, asks before anything irreversible, and folds what it
learns back into memory.

The design vocabulary lives in [`GLOSSARY.md`](./GLOSSARY.md); the decisions
that are expensive to reverse live in [`docs/adr/`](./docs/adr).

## How it is put together

```
src/core/            host-agnostic: persona, memory, policy, MCP bridge, motions
src/hosts/node/      SQLite + OpenAI + MCP SDK + an HTTP server and CLI
src/hosts/worker/    Durable Object + PiHarness + Lifecycle + MCPClientManager
src/routes.ts        the Owner's HTTP surface, identical on both hosts
src/ui/dashboard.ts  one static page, no build step
```

One core, two hosts — [ADR-0001](./docs/adr/0001-two-hosts-one-core.md). The Node
host is where durability is *observed* (it can be crashed on purpose); the
Durable Object host is where "always-on" is real.

### What bounds Muse

| Rule | Where it is enforced |
| --- | --- |
| Drafts by default; sending, deleting, trashing need an Approval | `hook(ToolTask, { beforeTool })` in `src/core/extensions/policy.ts` |
| The Owner's own address is the only recipient Muse may mail unattended | `isOwnerOnly()` in `src/core/mcp/exposure.ts` |
| `send_message`, `reply`, `forward`, `delete_event`, `update_event`, `respond_to_event` are offered but gated by Approval; spam/trash/sensitive-label tools are never offered | the exposure table, same file |
| Creating a calendar event is allowed, but inviting attendees needs an Approval | the same hook, via `needsApproval()` |
| Halting and Approval decisions | the same hook, read from documents on every call; `halt()` also aborts running and parked tasks |
| The daily tool-call budget and drafts-per-day cap | atomic reservations in `src/core/budget.ts` and `src/core/mcp/bridge.ts` (a hook cannot write a document) |
| Unknown MCP tools are not registered | `isRegistrableTool()` in `src/core/mcp/exposure.ts` |
| Google's own form elicitation is never auto-accepted | not implemented at all: the client declares no elicitation support, so such a call fails rather than being answered |

Governance is one hook rather than per-tool checks —
[ADR-0006](./docs/adr/0006-one-policy-hook.md) — because MCP tools arrive at
runtime and cannot check themselves.

## Quick start (Node)

```bash
npm install
cp mymuse.config.example.json mymuse.config.json   # set owner.email
export OPENAI_API_KEY=...

npm run muse -- init      # writes mymuse.config.json if absent
npm run muse -- auth      # Google OAuth on 127.0.0.1:8765
npm run muse -- serve     # http://127.0.0.1:8787
```

Open <http://127.0.0.1:8787>. The dashboard shows the transcript, pending
approvals, and four buttons for the Motions.

Google credentials are a separate step: [`docs/google-oauth.md`](./docs/google-oauth.md).

### Commands

```
mymuse init                 write a seed config
mymuse auth                 sign in to Google (loopback OAuth)
mymuse serve [--port 8787]  run the agent and the dashboard
mymuse status               status, usage, pending count
mymuse pending              what is waiting for an Approval
mymuse say "<text>"         tell Muse something now
mymuse motion digest|sweep|briefing|dreaming
mymuse approve <taskId> [--deny]
mymuse compact [instructions]  summarize older transcript entries
mymuse handoff <note>       start a new context with a handoff note
mymuse halt [reason] | resume
mymuse trace [n]            tail .mymuse/trace.jsonl
mymuse kpi                  summarize the unanswered-thread KPI samples
```

Mutating commands talk to a running `serve` over HTTP on purpose: pi's SQLite
storage has one owner, so two processes must not write the same file.

## What Muse actually does

- **Digest** — 07:00 local. Today's calendar plus every Unanswered thread, each
  with who asked, what they need, and what Muse recommends. Sent to the Owner.
- **Sweep** — 17:00 local. Drafts replies for up to `limits.draftsPerSweep`
  threads; anything ambiguous (money, contracts, legal, first contact, long
  threads) is listed with the reason it was *not* drafted.
- **Briefing** — on demand, for a meeting starting soon.
- **Dreaming** — 23:30 local. Reads the drafts the Owner edited, and stores the
  difference as a lesson in Memory.
- **Follow-ups** — `schedule_followup` parks a tool call until an exact time, so
  Muse can wake itself without a cron entry — [ADR-0007](./docs/adr/0007-one-continuous-conversation.md) explains why all of this shares one conversation.

## Memory

Two scopes, one document:

- **Owner memory** — this person's style, priorities, and who may be ignored.
- **Muse memory** — how to do the work: which labels mean what, which requests
  never deserve a draft.

`remember` writes, `read_memory` reads, and `update_memory` / `forget_memory`
let Dreaming merge and remove notes. The prompt shows only an index; full notes
are loaded on demand. Nothing is learned from the model's self-report alone —
the drafts in Gmail are the evidence.

## Trace, KPI, and Evals

The core emits structured Trace events for runs, model responses, tool calls,
Approval requests/decisions, KPI samples, and failure reports. Events carry IDs,
tool names, argument keys, and character counts rather than message bodies or
tool arguments. Node appends them to `.mymuse/trace.jsonl`; the Worker logs
them and keeps the newest 200 in Durable Object storage. The Goal's KPI is
counted deterministically from `gmail__search_threads` results
(`kpi.unanswered_threads`).

`npm run eval` runs the small trajectory dataset in `src/evals/` against a real
model and the fake Gmail/Calendar tools. It checks the tools called, drafts
created, digest contents, and KPI. It needs `OPENAI_API_KEY` and a
`mymuse.config.json`.

## Verification

```bash
npm test          # 54 tests, including a real process crash
npm run typecheck
npm run worker:check   # wrangler deploy --dry-run
```

The crash test starts a child process, kills it inside a tool call, reopens the
same SQLite file in a new runtime, and asserts two things: the run finishes, and
the tool — which is not `replay: "safe"` — does **not** run a second time.

What is **not** verified here: live Google APIs (no credentials in this
environment) and a deployed Durable Object (no Cloudflare account). The Worker
builds with `wrangler deploy --dry-run`; the Node host is exercised end to end
against a fake MCP server that speaks the same tool names and shapes.

## Deploying the Worker host

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GOOGLE_REFRESH_TOKEN
npx wrangler secret put MYMUSE_TOKEN
npx wrangler deploy
```

`MYMUSE_CONFIG` (a JSON string) overrides the config. The Worker host uses
Workers AI through the `AI` binding and requires a Web-application OAuth client
with an HTTPS callback — see [`docs/google-oauth.md`](./docs/google-oauth.md).

**Cron is a deploy-time setting on the Worker.** `wrangler.jsonc` declares three
triggers, and `src/hosts/worker/index.ts` picks the Motion by comparing the
scheduled wall-clock time with `MYMUSE_CONFIG.schedule`. If you change `schedule`
in the config, change the triggers to match: unlike the Node host, the Worker
cannot reschedule itself from a JSON file.

## Reading

- [`docs/design.md`](./docs/design.md) — the long form: the four pillars, the
  three lenses, and what building this actually required.
- [`GLOSSARY.md`](./GLOSSARY.md) — the words this project uses, and the ones it
  refuses to use.
- [`docs/adr/`](./docs/adr) — eleven decisions worth not re-litigating.
