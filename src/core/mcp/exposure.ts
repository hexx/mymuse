import type { MuseConfig } from "../config.ts";
import type { McpToolInfo } from "./contract.ts";

/**
 * Tools the model may call. Reads, drafts, labels, and calendar writes: every
 * one of them is recoverable, and every one is needed to do the work.
 */
const MODEL_TOOLS = new Set([
	"gmail__search_threads",
	"gmail__get_thread",
	"gmail__get_message",
	"gmail__list_drafts",
	"gmail__get_draft",
	"gmail__list_labels",
	"gmail__list_filters",
	"gmail__create_draft",
	"gmail__update_draft",
	"gmail__label_thread",
	"gmail__unlabel_thread",
	"gmail__label_message",
	"gmail__unlabel_message",
	"gmail__update_message_labels",
	"gmail__untrash_thread",
	"gmail__untrash_message",
	"gmail__create_label",
	"gmail__update_label",
	"gmail__create_filter",
	"calendar__list_calendars",
	"calendar__list_events",
	"calendar__get_event",
	"calendar__search_events",
	"calendar__suggest_time",
	"calendar__create_event",
]);

/**
 * Tools that leave the account or destroy something. Reachable from code — the
 * Owner's own instructions end in `approved_send` or `approved_delete_event` —
 * never offered to the model, so a successful prompt injection still has to
 * pass the Approval gate.
 */
/**
 * Tools Muse itself guarantees are side-effect free. Replay safety comes from
 * this set alone: a server's `readOnlyHint` is a claim, and a mutating tool that
 * claims to be read-only must still never be replayed after a crash.
 */
const READ_ONLY_TOOLS = new Set([
	"gmail__search_threads",
	"gmail__get_thread",
	"gmail__get_message",
	"gmail__list_drafts",
	"gmail__get_draft",
	"gmail__list_labels",
	"gmail__list_filters",
	"calendar__list_calendars",
	"calendar__list_events",
	"calendar__get_event",
	"calendar__search_events",
	"calendar__suggest_time",
]);

const APPROVAL_TOOLS = new Set([
	"gmail__send_message",
	"gmail__reply",
	"gmail__forward",
	"gmail__trash_thread",
	"gmail__trash_message",
	"gmail__mark_thread_spam",
	"gmail__mark_message_spam",
	"gmail__apply_sensitive_thread_label",
	"gmail__apply_sensitive_message_label",
	"calendar__delete_event",
	"calendar__respond_to_event",
	"calendar__update_event",
]);

/**
 * Calendar writes that can reach other people. An event with attendees sends
 * invitations, and an RSVP tells the organizer. Muse may put a block on its own
 * calendar unattended; telling someone else is an Approval.
 */
const CALENDAR_INVITES = new Set(["calendar__create_event", "calendar__update_event"]);

export function invitesOthers(call: {
	name: string;
	arguments: Record<string, unknown>;
}): boolean {
	if (!CALENDAR_INVITES.has(call.name)) return false;
	const value = call.arguments.attendeeEmails ?? call.arguments.attendees;
	if (typeof value === "string") return value.trim().length > 0;
	if (Array.isArray(value)) return value.length > 0;
	return false;
}

/**
 * Whether a tool call must pass an Approval. Fail closed for MCP tools: only a
 * name we explicitly classified as model-visible is exempt, so an unclassified
 * tool cannot be reached from code without the gate. Muse's own tools have no
 * `__` and carry their own semantics.
 */
export function requiresApproval(qualifiedName: string): boolean {
	if (!qualifiedName.includes("__")) return false;
	return !MODEL_TOOLS.has(qualifiedName);
}

export type Exposure = {
	readonly qualifiedName: string;
	readonly offeredToModel: boolean;
	readonly requiresApproval: boolean;
	readonly deferred: boolean;
	readonly replay: "safe" | "unsafe";
};

const QUALIFIED = /^[a-z][a-z0-9_-]*$/;

/** How one server tool is registered with pi. Unknown tools are kept, but never offered to the model. */
export function exposureFor(tool: McpToolInfo): Exposure {
	const qualifiedName = `${tool.server}__${tool.name}`;
	const known = MODEL_TOOLS.has(qualifiedName) || APPROVAL_TOOLS.has(qualifiedName);
	return {
		qualifiedName,
		offeredToModel: MODEL_TOOLS.has(qualifiedName),
		// A tool nobody classified is assumed dangerous: hiding it from the model
		// must not leave a code path that reaches it without an Approval.
		requiresApproval: APPROVAL_TOOLS.has(qualifiedName) || !known,
		// A tool we have never seen is reachable from code but hidden from the model,
		// until someone classifies it.
		deferred: !known,
		replay: READ_ONLY_TOOLS.has(qualifiedName) ? "safe" : "unsafe",
	};
}

/** Whether an MCP tool name is safe to register with pi. */
export function isRegistrableTool(exposure: Exposure): boolean {
	return QUALIFIED.test(exposure.qualifiedName);
}

/** Addresses Muse may mail without an Approval: the Owner, and nobody else. */
export function isOwnerOnly(call: { name: string; arguments: Record<string, unknown> }, config: MuseConfig): boolean {
	if (!/^(gmail__send_message|gmail__reply|gmail__forward)$/.test(call.name)) return false;
	const owner = config.owner.email.trim().toLowerCase();
	const addresses: string[] = [];
	for (const key of ["to", "cc", "bcc"] as const) {
		const value = call.arguments[key];
		if (typeof value === "string") addresses.push(...value.split(","));
		else if (Array.isArray(value)) addresses.push(...value.filter((v): v is string => typeof v === "string"));
	}
	const recipients = addresses.map((address) => address.trim().toLowerCase()).filter(Boolean);
	return recipients.length > 0 && recipients.every((address) => address === owner);
}
