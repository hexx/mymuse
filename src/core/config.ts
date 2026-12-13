/** How much thinking Muse may spend on a turn. */
export type ThinkingLevel = "minimal" | "low" | "medium" | "high";

/** Everything the Owner configured, in one place. Secrets live in the environment, never here. */
export type MuseConfig = {
	owner: { name: string; email: string };
	timezone: string;
	model: {
		/** A pi-ai provider id the host registered, such as `openai`. */
		provider: string;
		id: string;
		thinkingLevel: ThinkingLevel;
	};
	mcp: { gmail: string; calendar: string };
	/** Local times, `HH:MM`, in `timezone`. */
	schedule: { digest: string; sweep: string; dreaming: string };
	limits: { draftsPerSweep: number; dailyToolCalls: number };
	/** What makes a thread count toward the Goal. */
	unanswered: { ageHours: number; excludeLabels: string[]; ignoreSenders: string[] };
};

export const DEFAULT_CONFIG: MuseConfig = {
	owner: { name: "Owner", email: "owner@example.com" },
	timezone: "Asia/Tokyo",
	model: { provider: "openai", id: "gpt-5.4-mini", thinkingLevel: "low" },
	mcp: {
		gmail: "https://gmailmcp.googleapis.com/mcp/v1",
		calendar: "https://calendarmcp.googleapis.com/mcp/v1",
	},
	schedule: { digest: "07:00", sweep: "17:00", dreaming: "23:30" },
	limits: { draftsPerSweep: 10, dailyToolCalls: 200 },
	unanswered: {
		ageHours: 24,
		excludeLabels: ["CATEGORY_PROMOTIONS", "CATEGORY_UPDATES", "CATEGORY_SOCIAL", "CATEGORY_FORUMS"],
		ignoreSenders: [],
	},
};

function merge<T extends Record<string, unknown>>(base: T, patch: unknown): T {
	if (patch === null || typeof patch !== "object") return base;
	const merged: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
		const current = (base as Record<string, unknown>)[key];
		merged[key] =
			value !== null &&
			typeof value === "object" &&
			!Array.isArray(value) &&
			current !== null &&
			typeof current === "object" &&
			!Array.isArray(current)
				? merge(current as Record<string, unknown>, value)
				: value;
	}
	return merged as T;
}

export class ConfigurationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConfigurationError";
	}
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Reject a config that would fail later, at a confusing moment: a bad timezone
 * crashes the scheduler, and a bad limit silently disables the budget.
 */
function validate(config: MuseConfig): MuseConfig {
	const problems: string[] = [];
	try {
		new Intl.DateTimeFormat("en-CA", { timeZone: config.timezone }).format(new Date());
	} catch {
		problems.push(`timezone: 不明なタイムゾーンです（${String(config.timezone)}）`);
	}
	if (!config.owner.email.includes("@")) problems.push("owner.email: メールアドレスが必要です");
	for (const [key, value] of Object.entries(config.schedule)) {
		if (typeof value !== "string" || !HHMM.test(value)) {
			problems.push(`schedule.${key}: HH:MM 形式で指定してください（${String(value)}）`);
		}
	}
	for (const [key, value] of Object.entries(config.limits)) {
		if (!Number.isInteger(value) || value <= 0) {
			problems.push(`limits.${key}: 1以上の整数にしてください（${String(value)}）`);
		}
	}
	if (!config.model.provider.trim() || !config.model.id.trim()) {
		problems.push("model: provider と id の両方が必要です");
	}
	for (const [key, url] of Object.entries(config.mcp)) {
		try {
			const parsed = new URL(url);
			if (parsed.protocol !== "https:") problems.push(`mcp.${key}: https の URL が必要です`);
		} catch {
			problems.push(`mcp.${key}: URL として解釈できません（${String(url)}）`);
		}
	}
	if (problems.length > 0) {
		throw new ConfigurationError(`設定に問題があります:\n- ${problems.join("\n- ")}`);
	}
	return config;
}

/** Merge a partial config file over the defaults, then prove the result is usable. */
export function resolveConfig(patch: unknown): MuseConfig {
	const merged = merge(DEFAULT_CONFIG as unknown as Record<string, unknown>, patch) as unknown;
	return validate(merged as MuseConfig);
}

/** Today's date in the Owner's timezone, as `YYYY-MM-DD`. */
export function todayIn(timezone: string, now: number = Date.now()): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(new Date(now));
}

/** The next wall-clock time `hhmm` in `timezone`, as epoch milliseconds. */
export function nextOccurrence(timezone: string, hhmm: string, now: number = Date.now()): number {
	const [hour, minute] = hhmm.split(":").map(Number);
	const today = partsIn(timezone, now);
	const target = zonedEpoch(timezone, today.year, today.month, today.day, hour ?? 7, minute ?? 0);
	if (target > now) return target;

	// Tomorrow's calendar date, resolved through the zone again: adding 24 hours
	// would drift by an hour across a DST change.
	const tomorrow = new Date(Date.UTC(today.year, today.month - 1, today.day + 1));
	return zonedEpoch(
		timezone,
		tomorrow.getUTCFullYear(),
		tomorrow.getUTCMonth() + 1,
		tomorrow.getUTCDate(),
		hour ?? 7,
		minute ?? 0,
	);
}

function partsIn(timezone: string, now: number) {
	const format = new Intl.DateTimeFormat("en-CA", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	});
	const values: Record<string, number> = {};
	for (const part of format.formatToParts(new Date(now))) {
		if (part.type !== "literal") values[part.type] = Number(part.value);
	}
	return {
		year: values.year ?? 1970,
		month: values.month ?? 1,
		day: values.day ?? 1,
		hour: values.hour ?? 0,
		minute: values.minute ?? 0,
	};
}

/** The epoch time a wall clock in `timezone` names, by correcting a UTC guess with the zone's offset there. */
function zonedEpoch(
	timezone: string,
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
): number {
	const guess = Date.UTC(year, month - 1, day, hour, minute);
	const seen = partsIn(timezone, guess);
	const asUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
	const offset = asUtc - guess;
	const first = guess - offset;
	const check = partsIn(timezone, first);
	const corrected = Date.UTC(
		check.year,
		check.month - 1,
		check.day,
		check.hour,
		check.minute,
	);
	const resolved = first + (guess - corrected);
	// A wall clock inside a spring-forward gap does not exist. Resolve it to the
	// first instant after the gap, which is the requested time plus the shift.
	const roundTrip = partsIn(timezone, resolved);
	return roundTrip.hour === hour && roundTrip.minute === minute
		? resolved
		: resolved + 60 * 60 * 1000;
}
