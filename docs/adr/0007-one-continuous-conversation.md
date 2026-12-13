# Muse keeps one continuous conversation

Digests, follow-up sweeps, meeting briefings, dreaming, and the Owner's own messages all arrive in a single conversation. The origin of each input is recorded as an entry kind, not as a separate session.

A persistent agent is one that accumulates. Splitting the Motions into separate conversations would give each a clean context window and would also destroy the thing that makes Muse worth running: a follow-up sweep cannot learn from the briefing it wrote yesterday if they never share a transcript. The cost is a transcript that grows without bound, which is handled by compaction and by dreaming rather than by partition.

## Consequences

- Context pressure is a real design constraint: dreaming must compact Memory, and the conversation must be reset with a handoff note when compaction stops being enough.
- Every input carries an `entry.kind` naming its Motion, so traces, evals, and dreaming can still tell the strands apart.
- Sub-agents, if added later, are the exception: they get their own conversation and report back into this one.
