import type { PisenConfig } from "./config.ts";

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function threadsFrom(value: unknown): unknown[] | undefined {
	if (Array.isArray(value)) return value;
	if (!isRecord(value)) return undefined;
	if (Array.isArray(value.threads)) return value.threads;
	if (Array.isArray(value.items)) return value.items;
	if (value.result !== undefined) return threadsFrom(value.result);
	return undefined;
}

/** Find the thread array inside a `gmail__search_threads` tool result. */
export function parseThreadsOutput(output: unknown): unknown[] | undefined {
	if (!Array.isArray(output)) return threadsFrom(output);
	for (const block of output) {
		if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") continue;
		try {
			const parsed: unknown = JSON.parse(block.text);
			const threads = threadsFrom(parsed);
			if (threads) return threads;
		} catch {
			// Not JSON; maybe another block is.
		}
	}
	return undefined;
}

/**
 * Whether a Gmail search is the inbox-wide unanswered search rather than a
 * targeted lookup (for example a Briefing's participant search). Only the
 * full-inbox shape is evidence for the Goal's KPI trend.
 */
export function isGoalKpiQuery(query: unknown): boolean {
	if (typeof query !== "string") return false;
	const normalized = query.trim();
	if (!normalized) return false;
	if (!/(?:^|\s)in:inbox(?:\s|$)/i.test(normalized)) return false;
	if (/(?:^|[^-\w])(?:from|to|cc|bcc|subject|label|is|has|filename|list|deliveredto):/i.test(normalized)) {
		return false;
	}
	return true;
}

function ageHours(thread: UnknownRecord, now: number): number | undefined {
	if (typeof thread.ageHours === "number" && Number.isFinite(thread.ageHours)) {
		return thread.ageHours;
	}
	for (const key of ["lastMessageAt", "lastMessageDate", "updatedAt", "date", "timestamp"]) {
		const value = thread[key];
		if (typeof value === "number" && Number.isFinite(value)) {
			return (now - value) / 3_600_000;
		}
		if (typeof value === "string") {
			const parsed = Date.parse(value);
			if (Number.isFinite(parsed)) return (now - parsed) / 3_600_000;
		}
	}
	return undefined;
}

/** Whether a thread record has at least one field the KPI parser understands. */
function recognizableThread(value: UnknownRecord, now: number): boolean {
	if (Array.isArray(value.labels) || Array.isArray(value.labelIds)) return true;
	if (typeof value.from === "string" || typeof value.sender === "string") return true;
	if (
		typeof value.lastMessageFromMe === "boolean" ||
		typeof value.latestFromMe === "boolean" ||
		typeof value.isLatestInbound === "boolean"
	) {
		return true;
	}
	return ageHours(value, now) !== undefined;
}

/**
 * Count the Goal's KPI from the threads a search returned: the same rule the
 * prompt states, applied deterministically so a trace carries a number rather
 * than the model's self-report. An unrecognized MCP shape yields `undefined`
 * instead of a guessed zero (ADR-0010).
 */
export function countUnansweredThreads(
	threads: readonly unknown[],
	config: PisenConfig,
	now: number,
): number | undefined {
	if (threads.length === 0) return 0;
	const excludedLabels = config.unanswered.excludeLabels.map((label) => label.toLowerCase());
	const ignoredSenders = config.unanswered.ignoreSenders.map((sender) => sender.toLowerCase());
	const owner = config.owner.email.toLowerCase();
	let count = 0;
	let recognizable = 0;
	for (const value of threads) {
		if (!isRecord(value)) continue;
		if (recognizableThread(value, now)) recognizable += 1;
		const labels = Array.isArray(value.labels)
			? value.labels
			: Array.isArray(value.labelIds)
				? value.labelIds
				: [];
		const normalizedLabels = labels
			.filter((label): label is string => typeof label === "string")
			.map((label) => label.toLowerCase());
		if (!normalizedLabels.includes("inbox")) continue;
		if (normalizedLabels.some((label) => excludedLabels.includes(label))) continue;
		let sender = "";
		if (typeof value.from === "string") sender = value.from;
		else if (typeof value.sender === "string") sender = value.sender;
		const lowered = sender.toLowerCase();
		if (lowered && ignoredSenders.some((ignored) => lowered.includes(ignored))) continue;
		if (lowered && lowered.includes(owner)) continue;
		const latestInbound =
			value.lastMessageFromMe === false ||
			value.latestFromMe === false ||
			value.isLatestInbound === true;
		if (!latestInbound) continue;
		const age = ageHours(value, now);
		if (age === undefined || age < config.unanswered.ageHours) continue;
		count += 1;
	}
	if (recognizable === 0) return undefined;
	return count;
}
