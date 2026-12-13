import { defineDoc, defineSignal } from "@earendil-works/pi-durable";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";

/** What Muse carries between runs. `owner` is about the person, `muse` is about the work. */
export type MemoryState = { owner: string[]; muse: string[] };

export const MemoryDoc = defineDoc<MemoryState>({
	kind: "app.memory",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ owner: [], muse: [] }),
	checkpointWhen: () => false,
});

/** The kill switch. Checked before every tool call, so halting takes effect on the next call. */
export type ControlState = { halted: boolean; reason: string | null; since: number | null };

export const ControlDoc = defineDoc<ControlState>({
	kind: "app.control",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ halted: false, reason: null, since: null }),
	checkpointWhen: () => false,
});

/** Today's spend of the tool-call budget, reset when the Owner's date rolls over. */
export type BudgetState = { day: string; calls: number };

export const BudgetDoc = defineDoc<BudgetState>({
	kind: "app.budget",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ day: "", calls: 0 }),
	checkpointWhen: () => false,
});

/**
 * Drafts created today. `limits.draftsPerSweep` is enforced through this, because
 * a prompt that says "at most ten" is a suggestion a loop can ignore.
 */
export type DraftsState = { day: string; count: number };

export const DraftsDoc = defineDoc<DraftsState>({
	kind: "app.drafts",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ day: "", count: 0 }),
	checkpointWhen: () => false,
});

/** What Muse has sent to the Owner, so the dashboard can show it and a retry cannot double-send silently. */
export type OutboxState = { sent: { at: number; to: string; subject: string }[] };

export const OutboxDoc = defineDoc<OutboxState>({
	kind: "app.outbox",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ sent: [] }),
	checkpointWhen: () => false,
});

/** The Owner's answer to a parked tool call. */
export const ApprovalDecision = defineSignal({
	name: "app.approval",
	version: 1,
	schema: obj({ allow: bool(), note: opt(str()) }),
});

/** The kinds of input Muse receives, recorded on the entry so a run's origin survives compaction. */
export type InputKind =
	| "app.motion.digest"
	| "app.motion.sweep"
	| "app.motion.briefing"
	| "app.motion.dreaming"
	| "app.human.steer"
	| "app.human.approval"
	| "app.followup";

export const INPUT_KIND: Record<InputKind, InputKind> = {
	"app.motion.digest": "app.motion.digest",
	"app.motion.sweep": "app.motion.sweep",
	"app.motion.briefing": "app.motion.briefing",
	"app.motion.dreaming": "app.motion.dreaming",
	"app.human.steer": "app.human.steer",
	"app.human.approval": "app.human.approval",
	"app.followup": "app.followup",
};
