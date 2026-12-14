# Keep one conversation bounded with compaction, offloaded outputs, and editable Memory

Muse keeps one continuous conversation (ADR-0007), so context pressure is handled in three places rather than by splitting sessions. The harness's automatic Compaction is enabled explicitly with Muse's defaults and can be triggered manually through `runtime.compact()` / `POST /api/compact`; a handoff reset (`runtime.handoff()` / `POST /api/handoff`) starts a new context with a note while leaving the old transcript in storage. Large text tool outputs above 48 KB are stored in a conversation document and replaced by a pointer that names the `read_tool_output` tool, which can read the full text back with offset and limit. Memory is shown to the model as an index, and full notes are loaded on demand; `read_memory`, `update_memory`, and `forget_memory` give Dreaming a way to merge duplicates and remove contradictions instead of only appending.

## Consequences

- The model can always recover a truncated result; the pointer is part of the tool output it sees.
- Offloaded outputs are durable alongside the conversation and keep the newest 20 entries.
- Memory documents migrate from the old string arrays to identified items, so existing notes survive.
- Compaction summarizes the transcript; Dreaming still edits Memory from evidence. They are different operations.
